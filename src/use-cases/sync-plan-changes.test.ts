import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Bucket, PlanTask, TaskDetails } from '../domain/planner.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncPlan } from './sync-plan.ts';
import type { SourceRun } from './sync-site.ts';

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const ROOT = 'kb/Planner/Offsite 2026';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const NOTE = 'Planner/Offsite 2026/To do/Book the venue.md';

const BUCKETS: ReadonlyArray<Bucket> = [
  { id: 'b-todo', name: 'To do', orderHint: '8585 1' },
  { id: 'b-done', name: 'Done', orderHint: '8585 2' },
];

const task = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: 't-venue',
  title: 'Book the venue',
  bucketId: 'b-todo',
  orderHint: '8585 1',
  percentComplete: 0,
  priority: 5,
  start: '',
  due: '',
  completed: '',
  created: '2026-08-20T09:12:00Z',
  assigneeIds: [],
  labels: [],
  createdBy: 'Jane Doe',
  etag: 'W/"t-1"',
  ...over,
});

const details = (over: Partial<TaskDetails> = {}): TaskDetails => ({ description: 'Three rooms.', checklist: [], references: [], etag: 'W/"d-1"', ...over });

type Recorder = { readonly rows: Change[]; readonly stateAtRecord: Array<string | undefined>; readonly record: RecordChanges };

const recorder = (files: FilesFake, refused?: StepError): Recorder => {
  const rows: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  return {
    rows,
    stateAtRecord,
    record: async (changes) => {
      stateAtRecord.push(files.written.get(STATE_PATH));
      if (refused !== undefined) return err(refused);
      rows.push(...changes);
      return ok(undefined);
    },
  };
};

type Board = { readonly task: PlanTask; readonly details: TaskDetails };

const sync = async (
  files: FilesFake,
  board: ReadonlyArray<Board>,
  options: { readonly record?: RecordChanges; readonly at?: string; readonly dryRun?: boolean } = {}
): Promise<Result<SourceRun, StepError>> =>
  createSyncPlan({
    reader: createPlanReaderFake({
      plans: [PLAN],
      buckets: { [PLAN.id]: BUCKETS },
      tasks: { [PLAN.id]: board.map((entry) => entry.task) },
      details: Object.fromEntries(board.map((entry) => [entry.task.id, entry.details])),
    }),
    files,
    clock: createClockFake(options.at ?? '2026-09-12T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({ plan: PLAN, dryRun: options.dryRun ?? false, concurrency: 4, recordChanges: options.record });

// The plan synced once the day before, then again with what it holds now: the rows of the second run.
const rowsAfter = async (before: ReadonlyArray<Board>, now: ReadonlyArray<Board>): Promise<ReadonlyArray<Change>> => {
  const files = createFilesFake();
  await sync(files, before, { at: '2026-09-11T14:00:00Z' });
  const seen = recorder(files);
  await sync(files, now, { record: seen.record });
  return seen.rows;
};

const VENUE: Board = { task: task(), details: details() };

describe('the change rows of a Planner plan', () => {
  it('a task new in the plan gives an added row with its id and its note, and its note names the task, the plan and the bucket', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });

    expect(seen.rows).toEqual([{ sourceKind: 'plan', source: 'Offsite 2026', key: 't-venue', kind: 'added', what: [], who: 'unknown', path: NOTE }]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('task_id: t-venue\nplan_id: plan-1\nbucket_id: b-todo\n');
  });

  it('a task whose progress changed gives an updated row with status', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task({ percentComplete: 50, etag: 'W/"t-2"' }), details: details() }]);

    expect(rows).toEqual([{ sourceKind: 'plan', source: 'Offsite 2026', key: 't-venue', kind: 'updated', what: ['status'], who: 'unknown', path: NOTE }]);
  });

  it('a task given a due day gives an updated row with due', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task({ due: '2026-09-30', etag: 'W/"t-2"' }), details: details() }]);

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['due']]]);
  });

  it('a run where the plan did not change gives no row', async () => {
    const files = createFilesFake();
    await sync(files, [VENUE], { at: '2026-09-11T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });

  it('the row of a task is on disk before the state file holds the task', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });

    expect(seen.stateAtRecord).toEqual([undefined]);
    expect(files.written.get(STATE_PATH)).toContain('t-venue');
  });

  it('a row the change file refuses stops the plan before its state holds the task, so the next run gives the row again', async () => {
    const files = createFilesFake();
    const refused: StepError = { step: 'recordChanges', cause: 'write-failed', message: 'the disk is full' };

    const outcome = await sync(files, [VENUE], { record: recorder(files, refused).record });

    expect(outcome).toEqual({ ok: false, error: refused });
    expect(files.written.has(STATE_PATH)).toBe(false);
  });

  it('a dry run gives no row', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record, dryRun: true });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });
});
