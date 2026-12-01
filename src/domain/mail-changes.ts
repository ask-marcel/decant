import type { Change, ChangeWhat, ChangeWho } from './change-row.ts';
import type { ThreadRecord } from './mail-state.ts';
import type { MessageRecord } from './message-record.ts';
import { draftChanged, mailKey, readChanged, sameMarks } from './message-record.ts';
import { compareText } from './utilities/compare-text.ts';

// The rows of the mailbox: one for each thread a run wrote, keyed by the thread id, which does not
// change when a mail moves. The contract is `docs/change-file.md`.
const SOURCE = { sourceKind: 'mailbox', source: 'Mailbox' } as const;

const notePath = (record: ThreadRecord): string => `Mailbox/${record.file}`;

// The folder of the newest mail, which is where a reader finds the thread now.
const folderOf = (record: ThreadRecord | undefined): string | null => record?.messages?.at(-1)?.folder ?? null;

// One mail on both sides: the same Graph id, or the same Message-ID under a new Graph id after a move.
const sameMail = (left: MessageRecord, right: MessageRecord): boolean => left.id === right.id || (mailKey(left) !== '' && mailKey(left) === mailKey(right));

type Pair = { readonly before: MessageRecord; readonly after: MessageRecord };

const pairsOf = (before: ReadonlyArray<MessageRecord>, after: ReadonlyArray<MessageRecord>): ReadonlyArray<Pair> =>
  after.flatMap((held) => {
    const earlier = before.find((candidate) => sameMail(candidate, held));
    return earlier === undefined ? [] : [{ before: earlier, after: held }];
  });

// Compared as a set, the way a sweep compares them: Graph owes no order to the categories.
const sameCategories = (left: MessageRecord, right: MessageRecord): boolean =>
  sameMarks({ ...left, folderId: '', flag: '', importance: '' }, { ...right, folderId: '', flag: '', importance: '' });

// What a mail can change besides its text, in a fixed order.
const MARKED: ReadonlyArray<readonly [ChangeWhat, (pair: Pair) => boolean]> = [
  ['folder', ({ before, after }) => before.folderId !== after.folderId || before.folder !== after.folder],
  ['flag', ({ before, after }) => before.flag !== after.flag],
  ['category', ({ before, after }) => !sameCategories(before, after)],
  ['importance', ({ before, after }) => before.importance !== after.importance],
  ['read', ({ before, after }) => readChanged(before, after)],
];

// A draft edited, and nothing else changed on it: Graph also changes the time of a draft for a mark.
const edited = (pair: Pair): boolean => draftChanged(pair.before, pair.after) && !MARKED.some(([, changed]) => changed(pair));

// Each change of the thread on one mail or more, in a fixed order.
const MARKS: ReadonlyArray<readonly [ChangeWhat, (pair: Pair) => boolean]> = [...MARKED, ['draft_body', edited]];

// You wrote a mail when it is a draft of yours or comes from one of your addresses.
const isMine = (held: MessageRecord, own: ReadonlySet<string>): boolean => held.draft || own.has((held.from?.address ?? '').toLowerCase());

// Who wrote the new mails. With none, only a draft edit is surely yours: Graph does not tell who
// moved, marked, read or deleted a mail.
const whoWrote = (added: ReadonlyArray<MessageRecord>, what: ReadonlyArray<ChangeWhat>, ownAddresses: ReadonlyArray<string>): ChangeWho => {
  if (added.length === 0) return what.length === 1 && what[0] === 'draft_body' ? 'me' : 'unknown';
  const own = new Set(ownAddresses.map((address) => address.toLowerCase()));
  return added.every((held) => isMine(held, own)) ? 'me' : 'other';
};

const newest = (times: ReadonlyArray<string | undefined>): string | undefined =>
  times
    .filter((time): time is string => (time ?? '') !== '')
    .toSorted(compareText)
    .at(-1);

// The time the newest new mail arrived, or with none, the last time Graph changed a mail that changed.
const whenOf = (added: ReadonlyArray<MessageRecord>, changed: ReadonlyArray<Pair>): string | undefined =>
  added.length > 0 ? newest(added.map((held) => held.received)) : newest(changed.map((pair) => pair.after.modified));

type Diff = {
  readonly what: ReadonlyArray<ChangeWhat>;
  readonly added: ReadonlyArray<MessageRecord>;
  readonly removedIds: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<Pair>;
};

const diffOf = (before: ThreadRecord | undefined, after: ThreadRecord): Diff => {
  const held = before?.messages ?? [];
  const now = after.messages ?? [];
  const pairs = pairsOf(held, now);
  const knownIds = before?.messageIds ?? [];
  // A thread written before its mails were recorded knows them by id only.
  const added = now.filter((mail) => !knownIds.includes(mail.id) && !pairs.some((pair) => pair.after === mail));
  const removedIds = knownIds.filter((id) => !after.messageIds.includes(id) && !pairs.some((pair) => pair.before.id === id));
  const marks = MARKS.filter(([, changed]) => pairs.some(changed)).map(([what]) => what);
  const what: ReadonlyArray<ChangeWhat> = [...(added.length > 0 ? ['new_message' as const] : []), ...(removedIds.length > 0 ? ['removed_message' as const] : []), ...marks];
  return { what, added, removedIds, changed: pairs.filter((pair) => MARKS.some(([, test]) => test(pair))) };
};

const kindOf = (before: ThreadRecord | undefined, what: ReadonlyArray<ChangeWhat>): Change['kind'] => {
  if (before === undefined) return 'added';
  return what.length === 1 && what[0] === 'folder' ? 'moved' : 'updated';
};

// The row of a thread written, or none when the write changed none of its mails.
export const threadChange = (threadId: string, before: ThreadRecord | undefined, after: ThreadRecord, ownAddresses: ReadonlyArray<string>): Change | undefined => {
  const { what, added, removedIds, changed } = diffOf(before, after);
  if (what.length === 0) return undefined;
  const folder = folderOf(after);
  const previous = folderOf(before);
  return {
    ...SOURCE,
    key: threadId,
    kind: kindOf(before, what),
    what,
    who: whoWrote(added, what, ownAddresses),
    when: whenOf(added, changed),
    path: notePath(after),
    ...(before === undefined || before.file === after.file ? {} : { previousPath: notePath(before) }),
    threadId,
    newMessageIds: added.map((held) => held.id),
    removedMessageIds: removedIds,
    folder,
    previousFolder: before !== undefined && previous !== folder ? previous : null,
  };
};

// The row of a thread whose mails are all gone, with where its note went under the archive.
export const threadRemoved = (threadId: string, before: ThreadRecord, archivePath: string | undefined): Change => ({
  ...SOURCE,
  key: threadId,
  kind: 'removed',
  what: ['removed_message'],
  who: 'unknown',
  path: notePath(before),
  ...(archivePath === undefined ? {} : { archivePath }),
  threadId,
  newMessageIds: [],
  removedMessageIds: before.messageIds,
  folder: folderOf(before),
  previousFolder: null,
});
