import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import type { GroupThread } from '../domain/group-thread.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncGroup } from './sync-group.ts';

const GROUP = { id: '0d3b-group', name: 'Northwind', mail: 'northwind@example.com' };
const STATE_PATH = 'kb/Group inboxes/Northwind/.sync-state.json';

const thread = (lastDelivered: string): GroupThread => ({ id: 'AAQkAD-thread', topic: 'Budget', lastDelivered, hasAttachments: false });

// A post as a group inbox records it: no mail folder, flag, importance, category or Message-ID.
const post = (received: string): MessageRecord => ({
  ...{ id: 'p1', received, subject: 'Budget', from: { name: 'Jane Doe', address: 'jane@example.com' }, to: [], cc: [] },
  ...{ folderId: '', flag: '', importance: '', categories: [], folder: '', draft: false, internetMessageId: '', preview: '', attachments: [], linked: [] },
});

// A group inbox after a prune on 2 December with 7 days left: its one old thread is gone. A group with
// no day reads the whole listing at each run.
const prunedState = (since: string | undefined): GroupState => ({
  ...emptyGroupState(GROUP.id, GROUP.name),
  prunedBefore: '2026-11-25',
  ...(since === undefined ? {} : { since }),
});

type Synced = { readonly rendered: number; readonly rows: ReadonlyArray<Change>; readonly state: GroupState };

const sync = async (listing: ReadonlyArray<GroupThread>, reach: { readonly before?: string; readonly since?: string } = {}): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeGroupState(prunedState(reach.before)) } });
  const rows: Change[] = [];
  let rendered = 0;
  const syncGroup = createSyncGroup({
    reader: createGroupReaderFake({ threads: { [GROUP.id]: listing } }),
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake('2026-12-03T09:00:00Z'),
    kbRoot: 'kb',
    renderThreadFor: () => async (input) => {
      rendered += 1;
      const record = {
        ...{ folder: '2026-09-01-budget', conversationIds: input.conversationIds, file: 'threads/2026-09-01-budget/budget.md', attachments: [], inlineImages: [] },
        ...{ messageIds: ['p1'], lastMessage: listing[0]?.lastDelivered ?? '', messages: [post(listing[0]?.lastDelivered ?? '')] },
      };
      return ok({ kind: 'rendered' as const, thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  });
  await syncGroup({
    group: GROUP,
    maxBytes: 1024,
    concurrency: 1,
    dryRun: false,
    ...(reach.since === undefined ? {} : { since: reach.since }),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rendered, rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

describe('a group inbox read again after a prune', () => {
  it('does not bring back a pruned thread with no new post', async () => {
    const synced = await sync([thread('2026-09-01T09:00:00Z')]);

    expect(synced.rendered).toBe(0);
    expect(synced.state.prunedBefore).toBe('2026-11-25');
  });

  it('a pruned thread with a new post comes back whole, as added', async () => {
    const synced = await sync([thread('2026-12-02T09:00:00Z')]);

    expect(synced.rendered).toBe(1);
    expect(synced.rows.map((row) => [row.sourceKind, row.kind])).toEqual([['group', 'added']]);
  });

  it('a day given by hand before the mark brings the old thread back, and the mark goes', async () => {
    const synced = await sync([thread('2026-09-01T09:00:00Z')], { before: '2026-11-25', since: '2026-08-01' });

    expect(synced.rendered).toBe(1);
    expect(synced.state.prunedBefore).toBeUndefined();
  });
});
