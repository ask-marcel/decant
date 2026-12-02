import type { Change, ChangeWhat, ChangeWho } from './change-row.ts';
import type { ChannelPost, PostMessage } from './channel-post.ts';
import { relativeTo } from './index-page.ts';
import { DELETED } from './team-state.ts';
import type { PostRecord } from './team-state.ts';
import { compareText } from './utilities/compare-text.ts';

// The rows of a team: one for each post of a channel that a run wrote or put aside, keyed by the id of
// the root post, which no reply and no edit changes. The contract is `docs/change-file.md`.

// Which team, which channel, and the knowledge base the paths are relative to.
export type PostOf = { readonly teamId: string; readonly team: string; readonly channelId: string; readonly kbRoot: string };

const commonOf = (
  of: PostOf,
  postId: string,
  file: string,
  archived: string | undefined
): Pick<Change, 'sourceKind' | 'source' | 'key' | 'path' | 'archivePath' | 'teamId' | 'channelId'> => ({
  sourceKind: 'team',
  source: of.team,
  key: postId,
  path: relativeTo(of.kbRoot, file),
  ...(archived === undefined ? {} : { archivePath: relativeTo(of.kbRoot, archived) }),
  teamId: of.teamId,
  channelId: of.channelId,
});

// Who wrote the new and the edited messages: you, when you wrote each of them. Graph does not tell
// who deleted a message, and a read that did not know who you are does not tell either.
const whoWrote = (messages: ReadonlyArray<PostMessage>): ChangeWho => {
  if (messages.some((message) => message.mine === false)) return 'other';
  return messages.length > 0 && messages.every((message) => message.mine === true) ? 'me' : 'unknown';
};

// The last time Graph changed one of the messages that changed, else the post.
const whenOf = (changed: ReadonlyArray<PostMessage>, post: ChannelPost): string =>
  changed
    .map((message) => message.modified)
    .toSorted(compareText)
    .at(-1) ?? post.lastModified;

export type PostWritten = {
  readonly of: PostOf;
  readonly post: ChannelPost;
  readonly before: PostRecord | undefined;
  readonly after: PostRecord;
  // Where the earlier note went under the archive, when it went there.
  readonly archived?: string;
};

const pathsOf = (input: PostWritten, before: PostRecord): Pick<Change, 'previousPath'> =>
  before.file === input.after.file ? {} : { previousPath: relativeTo(input.of.kbRoot, before.file) };

const added = (input: PostWritten, messages: ReadonlyArray<PostMessage>): Change => {
  const shown = messages.filter((message) => !message.deleted);
  return {
    ...commonOf(input.of, input.post.id, input.after.file, input.archived),
    kind: 'added',
    what: ['new_message'],
    who: whoWrote(shown),
    when: input.post.lastModified,
    newMessageIds: shown.map((message) => message.id),
    editedMessageIds: [],
    removedMessageIds: [],
  };
};

// A post written before the marks, or read without its replies, cannot say what changed.
const unmarked = (input: PostWritten, before: PostRecord): Change => ({
  ...commonOf(input.of, input.post.id, input.after.file, input.archived),
  ...pathsOf(input, before),
  kind: 'updated',
  what: ['content'],
  who: 'unknown',
  when: input.post.lastModified,
});

const diffed = (input: PostWritten, before: PostRecord, marks: Readonly<Record<string, string>>, messages: ReadonlyArray<PostMessage>): Change | undefined => {
  const replies = messages.filter((message) => !message.deleted && marks[message.id] === undefined);
  const edited = messages.filter((message) => !message.deleted && marks[message.id] !== undefined && marks[message.id] !== message.edited);
  const removed = messages.filter((message) => message.deleted && marks[message.id] !== undefined && marks[message.id] !== DELETED);
  const what: ReadonlyArray<ChangeWhat> = [
    ...(replies.length > 0 ? ['reply' as const] : []),
    ...(edited.length > 0 ? ['content' as const] : []),
    ...(removed.length > 0 ? ['removed_message' as const] : []),
  ];
  if (what.length === 0) return undefined;
  return {
    ...commonOf(input.of, input.post.id, input.after.file, input.archived),
    ...pathsOf(input, before),
    kind: 'updated',
    what,
    who: whoWrote([...replies, ...edited]),
    when: whenOf([...replies, ...edited, ...removed], input.post),
    newMessageIds: replies.map((message) => message.id),
    editedMessageIds: edited.map((message) => message.id),
    removedMessageIds: removed.map((message) => message.id),
  };
};

// The row of a post a run wrote, or none when no message of it changed: a reaction, which changes the
// post and none of its messages.
export const postWritten = (input: PostWritten): Change | undefined => {
  const { before, post } = input;
  if (before === undefined) return added(input, post.messages ?? [{ id: post.id, modified: post.lastModified, edited: '', deleted: false, writerId: '' }]);
  if (before.messages === undefined || post.messages === undefined) return unmarked(input, before);
  return diffed(input, before, before.messages, post.messages);
};

// The row of a post deleted in Teams: the note it had, and where the note went.
export const postRemoved = (of: PostOf, postId: string, record: PostRecord, archived: string | undefined, when: string | undefined): Change => ({
  ...commonOf(of, postId, record.file, archived),
  kind: 'removed',
  what: ['removed_message'],
  who: 'unknown',
  when,
  newMessageIds: [],
  editedMessageIds: [],
  removedMessageIds: Object.entries(record.messages ?? { [postId]: '' })
    .filter(([, mark]) => mark !== DELETED)
    .map(([id]) => id),
});
