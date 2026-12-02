import type { Change, ChangeWhat, ChangeWho } from './change-row.ts';
import type { ChatMessage } from './chat-message.ts';
import { CHATS_SOURCE, dayHash } from './chat-state.ts';
import type { DayRecord } from './chat-state.ts';
import { relativeTo } from './index-page.ts';
import { compareText } from './utilities/compare-text.ts';

// The rows of the chats: one for each note of a chat and a day that a run wrote or put aside, keyed by
// the chat and the day. The contract is `docs/change-file.md`.

// Which note: the chat, the day, and the knowledge base the paths are relative to.
export type DayOf = { readonly chatId: string; readonly day: string; readonly kbRoot: string };

const commonOf = (of: DayOf, file: string, archived: string | undefined): Pick<Change, 'sourceKind' | 'source' | 'key' | 'path' | 'archivePath' | 'chatId' | 'day'> => ({
  sourceKind: CHATS_SOURCE.kind,
  source: CHATS_SOURCE.name,
  key: `${of.chatId}/${of.day}`,
  path: relativeTo(of.kbRoot, file),
  ...(archived === undefined ? {} : { archivePath: relativeTo(of.kbRoot, archived) }),
  chatId: of.chatId,
  day: of.day,
});

// Who wrote the new and the edited messages: you, when you wrote each of them. A read that did not
// know who you are, or a change with no message to name, does not tell.
const whoWrote = (messages: ReadonlyArray<ChatMessage>): ChangeWho => {
  if (messages.some((message) => message.mine === false)) return 'other';
  return messages.length > 0 && messages.every((message) => message.mine === true) ? 'me' : 'unknown';
};

// The time the newest new message was written. Teams gives no time for an edit or a delete.
const whenOf = (added: ReadonlyArray<ChatMessage>): Pick<Change, 'when'> => ({
  when: added
    .map((message) => message.sent)
    .filter((sent) => sent !== '')
    .toSorted(compareText)
    .at(-1),
});

export type DayWritten = {
  readonly of: DayOf;
  readonly before: DayRecord | undefined;
  readonly after: DayRecord;
  readonly messages: ReadonlyArray<ChatMessage>;
  // Where the earlier note went under the archive, when it went there.
  readonly archived?: string;
};

// A day written before the marks cannot say what changed: the same messages are no change, and others
// are `content`.
const legacy = (input: DayWritten, before: DayRecord): Change | undefined =>
  before.hash === dayHash(input.messages) ? undefined : { ...commonOf(input.of, input.after.file, input.archived), kind: 'updated', what: ['content'], who: 'unknown' };

const diffed = (input: DayWritten, before: Readonly<Record<string, string>>): Change | undefined => {
  const after = input.after.ids ?? {};
  const added = input.messages.filter((message) => before[message.id] === undefined);
  const edited = input.messages.filter((message) => before[message.id] !== undefined && before[message.id] !== after[message.id]);
  const removedIds = Object.keys(before).filter((id) => after[id] === undefined);
  const what: ReadonlyArray<ChangeWhat> = [
    ...(added.length > 0 ? ['new_message' as const] : []),
    ...(edited.length > 0 ? ['content' as const] : []),
    ...(removedIds.length > 0 ? ['removed_message' as const] : []),
  ];
  if (what.length === 0) return undefined;
  return {
    ...commonOf(input.of, input.after.file, input.archived),
    kind: 'updated',
    what,
    who: whoWrote([...added, ...edited]),
    ...whenOf(added),
    newMessageIds: added.map((message) => message.id),
    editedMessageIds: edited.map((message) => message.id),
    removedMessageIds: removedIds,
  };
};

// The row of a day a run wrote, or none when no message of it changed: a day written again for a file
// or a picture that did not arrive before.
export const dayWritten = (input: DayWritten): Change | undefined => {
  const { before } = input;
  if (before === undefined) {
    return {
      ...commonOf(input.of, input.after.file, input.archived),
      kind: 'added',
      what: ['new_message'],
      who: whoWrote(input.messages),
      ...whenOf(input.messages),
      newMessageIds: input.messages.map((message) => message.id),
      editedMessageIds: [],
      removedMessageIds: [],
    };
  }
  return before.ids === undefined ? legacy(input, before) : diffed(input, before.ids);
};

// The row of a day that no longer holds a message: the note it had, and where the note went.
export const dayRemoved = (of: DayOf, before: DayRecord, archived: string | undefined): Change => ({
  ...commonOf(of, before.file, archived),
  kind: 'removed',
  what: ['removed_message'],
  who: 'unknown',
  newMessageIds: [],
  editedMessageIds: [],
  removedMessageIds: Object.keys(before.ids ?? {}),
});
