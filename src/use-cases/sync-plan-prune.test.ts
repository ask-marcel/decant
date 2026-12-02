import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyPlanState, planRootName, serializePlanState } from '../domain/plan-state.ts';
import type { PlanState } from '../domain/plan-state.ts';
import type { PlanTask } from '../domain/planner.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncPlan } from './sync-plan.ts';

const PLAN = { id: 'plan-1', title: 'Launch', groupId: 'group-1' };
const STATE_PATH = `kb/${planRootName(PLAN.title)}/.sync-state.json`;

const task = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: 'flyers',
  title: 'Print flyers',
  bucketId: 'b-done',
  orderHint: '8585 1',
  percentComplete: 100,
  priority: 5,
  start: '',
  due: '',
  completed: '2026-10-01',
  created: '2026-08-20T09:12:00Z',
  assigneeIds: [],
  labels: [],
  createdBy: 'Jane Doe',
  etag: 'W/"t-1"',
  ...over,
});

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: PlanState };

const sync = async (state: PlanState, tasks: ReadonlyArray<PlanTask>): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializePlanState(state) } });
  const rows: Change[] = [];
  await createSyncPlan({
    reader: createPlanReaderFake({
      plans: [PLAN],
      buckets: { [PLAN.id]: [{ id: 'b-done', name: 'Done', orderHint: '1' }] },
      tasks: { [PLAN.id]: tasks },
      details: Object.fromEntries(tasks.map((one) => [one.id, { description: '', checklist: [], references: [], etag: 'W/"d-1"' }])),
    }),
    files,
    clock: createClockFake('2026-12-02T10:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({
    plan: PLAN,
    dryRun: false,
    concurrency: 1,
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

describe('a sync of a Planner plan after a prune', () => {
  it('the next run does not bring back a task that the prune deleted, and a task opened again comes back as added', async () => {
    const reopened = task({ id: 'hall', title: 'Book hall', percentComplete: 50, completed: '' });
    const { rows, state } = await sync({ ...emptyPlanState(PLAN), prunedBefore: '2026-11-25' }, [task(), reopened]);

    expect(rows.map((row) => [row.key, row.kind])).toEqual([['hall', 'added']]);
    expect(Object.keys(state.tasks)).toEqual(['hall']);
  });

  it('each listed task gets its completion day kept beside its record', async () => {
    const { state } = await sync(emptyPlanState(PLAN), [task(), task({ id: 'hall', title: 'Book hall', percentComplete: 50, completed: '' })]);

    expect(state.ages).toEqual({ flyers: { completed: '2026-10-01' }, hall: {} });
  });
});
