import { describe, expect, it } from 'bun:test';
import { emptyChatsState } from './chat-state.ts';
import type { ChatRecord, ChatsState, DayRecord } from './chat-state.ts';
import { chatUnits, withoutChatDays } from './prune-chats.ts';
import { judge, keepKey } from './prune-rule.ts';

const CHAT_ID = '19:aaa111@thread.v2';
const FOLDER = 'kb/Chats/Budget review';

const day = (name: string): DayRecord => ({ file: `${FOLDER}/${name}.md`, hash: 'h', messages: 2, held: [`${FOLDER}/${name}/_inline/m1-chart.png`] });

const state = (days: ChatRecord['days']): ChatsState => ({
  ...emptyChatsState(),
  chats: { [CHAT_ID]: { name: 'Budget review', folder: 'Budget review', kind: 'group', lastMessageAt: '2026-12-01T09:00:00Z', days } },
});

describe('the units of the chats', () => {
  it('each old day of an active chat is a unit with its note and its files, and a day after the limit is young', () => {
    const [old, fresh] = chatUnits(state({ '2026-09-01': day('2026-09-01'), '2026-12-01': day('2026-12-01') }), 'kb');

    expect(old?.files).toStrictEqual([`${FOLDER}/2026-09-01.md`, `${FOLDER}/2026-09-01/_inline/m1-chart.png`]);
    expect(old?.row).toEqual({
      sourceKind: 'chats',
      source: 'Chats',
      key: `${CHAT_ID}/2026-09-01`,
      kind: 'pruned',
      what: [],
      who: 'unknown',
      path: 'Chats/Budget review/2026-09-01.md',
      chatId: CHAT_ID,
      day: '2026-09-01',
    });
    expect(old && judge(old.facts, '2026-11-25', new Set())).toEqual({ kind: 'prune', age: '2026-09-01' });
    expect(fresh && judge(fresh.facts, '2026-11-25', new Set())).toEqual({ kind: 'young' });
  });

  it('a key that is not a day stays, with date not known', () => {
    const [undated] = chatUnits(state({ undated: day('undated') }), 'kb');

    expect(undated && judge(undated.facts, '2026-11-25', new Set())).toEqual({ kind: 'keep', reason: 'date not known' });
  });

  it('the keep list keeps a day, and a day with no files beside its note has only its note', () => {
    const [kept, plain] = chatUnits(state({ '2026-09-01': day('2026-09-01'), '2026-09-02': { file: `${FOLDER}/2026-09-02.md`, hash: 'h', messages: 1 } }), 'kb');

    expect(kept && judge(kept.facts, '2026-11-25', new Set([keepKey('chats', 'Chats', `${CHAT_ID}/2026-09-01`)]))).toEqual({ kind: 'keep', reason: 'in the keep list' });
    expect(plain?.files).toStrictEqual([`${FOLDER}/2026-09-02.md`]);
  });

  it('a chat whose days are all pruned keeps its record, with no days', () => {
    const held = state({ '2026-09-01': day('2026-09-01') });
    const left = withoutChatDays(held, chatUnits(held, 'kb'));

    expect(left.chats[CHAT_ID]).toEqual({ name: 'Budget review', folder: 'Budget review', kind: 'group', lastMessageAt: '2026-12-01T09:00:00Z', days: {} });
  });
});
