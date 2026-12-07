import { describe, expect, it } from 'bun:test';
import { emptyGroupState } from './group-state.ts';
import type { GroupState } from './group-state.ts';
import type { ThreadRecord } from './mail-state.ts';
import { groupUnits } from './prune-group.ts';
import { judge, keepKey } from './prune-rule.ts';
import { threadIdOf } from './thread-id.ts';

const ROOT = 'kb/Group inboxes/Northwind';
const SOURCE = 'Northwind (group inbox)';

const thread = (folder: string, lastMessage: string): ThreadRecord => ({
  folder,
  conversationIds: [folder],
  file: `threads/${folder}/note.md`,
  messageIds: ['p1'],
  lastMessage,
  attachments: [`${ROOT}/threads/${folder}/_attachments/Plan.pdf`],
  inlineImages: [`${ROOT}/_inline/${folder}.png`],
});

const state = (threads: GroupState['threads'], retry: GroupState['retry'] = {}): GroupState => ({ ...emptyGroupState('g1', 'Northwind'), threads, retry });

const units = (held: GroupState): ReturnType<typeof groupUnits> => groupUnits(held, { kbRoot: 'kb', root: ROOT, source: SOURCE, groupId: 'g1' });

describe('the units of a group inbox', () => {
  it('a thread is a unit with its note and its files, aged by its last post, and a thread with a new post is young', () => {
    const [old, fresh] = units(state({ old: thread('2026-09-01-old', '2026-09-01T09:00:00Z'), fresh: thread('2026-09-02-fresh', '2026-12-01T09:00:00Z') }));

    expect(old?.note).toBe('Group inboxes/Northwind/threads/2026-09-01-old/note.md');
    expect(old?.files).toStrictEqual([`${ROOT}/threads/2026-09-01-old/note.md`, `${ROOT}/threads/2026-09-01-old/_attachments/Plan.pdf`]);
    expect(old?.row).toEqual({
      sourceKind: 'group',
      source: SOURCE,
      key: threadIdOf('old'),
      kind: 'pruned',
      what: [],
      who: 'unknown',
      path: 'Group inboxes/Northwind/threads/2026-09-01-old/note.md',
      threadId: threadIdOf('old'),
      groupId: 'g1',
    });
    expect(old && judge(old.facts, '2026-11-25', new Set())).toEqual({ kind: 'prune', age: '2026-09-01T09:00:00Z' });
    expect(fresh && judge(fresh.facts, '2026-11-25', new Set())).toEqual({ kind: 'young' });
  });

  it('a thread owed another try stays with state not known, and the keep list keeps a thread', () => {
    const [owed, kept] = units(
      state({ owed: thread('a', '2026-09-01T09:00:00Z'), kept: thread('b', '2026-09-01T09:00:00Z') }, { owed: { attempts: 1, reason: 'transient: timeout' } })
    );

    expect(owed && judge(owed.facts, '2026-11-25', new Set())).toEqual({ kind: 'keep', reason: 'state not known' });
    expect(kept && judge(kept.facts, '2026-11-25', new Set([keepKey('group', SOURCE, threadIdOf('kept'))]))).toEqual({ kind: 'keep', reason: 'in the keep list' });
  });
});
