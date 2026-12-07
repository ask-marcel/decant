import type { Change } from './change-row.ts';
import { CHATS_SOURCE } from './chat-state.ts';
import type { ChatsState, DayRecord } from './chat-state.ts';
import { relativeTo } from './index-page.ts';
import { isDay } from './prune-folders.ts';
import type { PruneUnit } from './prune-mail.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';

// A day of a chat is never live: it stands alone, aged by its day, so an active chat loses its old days.
const factsOf = (key: string, day: string): UnitFacts =>
  isDay(day) ? { key: keepKey(CHATS_SOURCE.kind, CHATS_SOURCE.name, key), age: day } : { key: keepKey(CHATS_SOURCE.kind, CHATS_SOURCE.name, key) };

// The row of a pruned day, keyed as the rows of the sync are: by the chat and the day.
const rowOf = (chatId: string, day: string, note: string): Change => ({
  sourceKind: CHATS_SOURCE.kind,
  source: CHATS_SOURCE.name,
  key: `${chatId}/${day}`,
  kind: 'pruned',
  what: [],
  who: 'unknown',
  path: note,
  chatId,
  day,
});

const unitOf = (kbRoot: string, chatId: string, day: string, record: DayRecord): PruneUnit => {
  const note = relativeTo(kbRoot, record.file);
  return { facts: factsOf(`${chatId}/${day}`, day), note, files: [record.file, ...(record.held ?? [])], row: rowOf(chatId, day, note), ageLabel: 'day' };
};

// Every day of every chat as a unit: its note and the files it keeps beside it.
export const chatUnits = (state: ChatsState, kbRoot: string): ReadonlyArray<PruneUnit> =>
  Object.entries(state.chats).flatMap(([chatId, chat]) => Object.entries(chat.days).map(([day, record]) => unitOf(kbRoot, chatId, day, record)));

// The state without the pruned days, found by their notes. A chat keeps its record when it has no day
// left: its folder, the time of its last message and its reach say where the next read starts.
export const withoutChatDays = (state: ChatsState, pruned: ReadonlyArray<PruneUnit>): ChatsState => {
  const gone = new Set(pruned.flatMap((unit) => unit.files));
  const chats = Object.entries(state.chats).map(([chatId, chat]) => [
    chatId,
    { ...chat, days: Object.fromEntries(Object.entries(chat.days).filter(([, day]) => !gone.has(day.file))) },
  ]);
  return { ...state, chats: Object.fromEntries(chats) };
};
