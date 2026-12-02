import { describe, expect, it } from 'bun:test';
import { emptyPlanState, serializePlanState } from '../domain/plan-state.ts';
import type { PlanState } from '../domain/plan-state.ts';
import type { ItemAge } from '../domain/prune-mark.ts';
import { ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { emptyTodoState, serializeTodoState } from '../domain/todo-state.ts';
import type { TodoState } from '../domain/todo-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const TODO_ROOT = 'kb/To Do/Tasks';
const PLAN_ROOT = 'kb/Planner/Launch';

const task = (
  root: string,
  name: string,
  status: string
): { readonly file: string; readonly lastModified: string; readonly title: string; readonly marks: Readonly<Record<string, string>> } => ({
  file: `${root}/undated/${name}.md`,
  lastModified: '2025-11-02T08:00:00Z',
  title: name,
  marks: { status },
});

const todoState = (tasks: TodoState['tasks'], ages: Readonly<Record<string, ItemAge>>): TodoState => ({ ...emptyTodoState('list-1', 'Tasks'), tasks, ages });

const planState = (tasks: PlanState['tasks'], ages: Readonly<Record<string, ItemAge>>): PlanState => ({
  ...emptyPlanState({ id: 'plan-1', title: 'Launch', groupId: 'group-1' }),
  tasks,
  ages,
});

const sources: ReadonlyArray<SyncedSource> = [
  { kind: 'todo', id: 'list-1', name: 'Tasks', lastRun: '', fileCount: 0 },
  { kind: 'plan', id: 'plan-1', name: 'Launch', lastRun: '', fileCount: 0 },
];

const prune = async (files: FilesFake, dryRun = false): Promise<Awaited<ReturnType<ReturnType<typeof createPrune>>>> =>
  createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(sources),
    owesDelete: async () => undefined,
  })({ days: 7, dryRun, skip: [], keepFolders: [], keepList: new Set(), recordChanges: async () => ok(undefined) });

describe('pruning the tasks of To Do and Planner', () => {
  it('an open task from last year stays, a task completed before the limit is deleted, and a task that repeats stays', async () => {
    const tasks = {
      open: task(TODO_ROOT, 'Book the venue', 'notStarted'),
      done: task(TODO_ROOT, 'Send invites', 'completed'),
      weekly: task(TODO_ROOT, 'Water the plants', 'completed'),
    };
    const files = createFilesFake({
      texts: {
        [`${TODO_ROOT}/.sync-state.json`]: serializeTodoState(todoState(tasks, { done: { completed: '2026-10-01' }, weekly: { completed: '2026-10-01', repeats: true } })),
        [tasks.open.file]: '# Book the venue',
        [tasks.done.file]: '# Send invites',
        [tasks.weekly.file]: '# Water the plants',
        [`${TODO_ROOT}/_index.md`]: '# Tasks\n\n- [Book the venue](undated/Book%20the%20venue.md)\n- 2026-10-01 [Send invites](<undated/Send invites.md>)\n',
      },
    });
    const outcome = await prune(files);

    expect(files.written.has(tasks.open.file)).toBe(true);
    expect(files.written.has(tasks.done.file)).toBe(false);
    expect(files.written.has(tasks.weekly.file)).toBe(true);
    expect(files.written.get(`${TODO_ROOT}/_index.md`)).toBe('# Tasks\n\n- [Book the venue](undated/Book%20the%20venue.md)\n');
    expect(outcome.ok && outcome.value[0]?.lines).toEqual([
      { action: 'keep', path: 'To Do/Tasks/undated/Book the venue.md', why: 'not completed' },
      { action: 'prune', path: 'To Do/Tasks/undated/Send invites.md', why: 'completed 2026-10-01' },
      { action: 'keep', path: 'To Do/Tasks/undated/Water the plants.md', why: 'repeats' },
    ]);
  });

  it('a completed task whose day was not kept yet stays, and so does a task written before its marks', async () => {
    const tasks = { done: task(TODO_ROOT, 'Send invites', 'completed'), old: { file: `${TODO_ROOT}/undated/Old.md`, lastModified: '2025-01-01T00:00:00Z', title: 'Old' } };
    const files = createFilesFake({ texts: { [`${TODO_ROOT}/.sync-state.json`]: serializeTodoState(todoState(tasks, {})) } });
    const outcome = await prune(files, true);

    expect(outcome.ok && outcome.value[0]?.lines.map((line) => line.why)).toEqual(['date not known', 'state not known']);
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, in a To Do list and in a plan, but not a note a task holds again', async () => {
    const open = task(TODO_ROOT, 'Book the venue', 'notStarted');
    const hall = { ...task(PLAN_ROOT, 'Book hall', '50'), fingerprint: 'f2' };
    const files = createFilesFake({
      texts: {
        [`${TODO_ROOT}/.sync-state.json`]: serializeTodoState({
          ...todoState({ open, later: task(TODO_ROOT, 'Later', 'notStarted') }, {}),
          pruneOwed: [open.file, `${TODO_ROOT}/undated/Send invites.md`],
        }),
        [`${PLAN_ROOT}/.sync-state.json`]: serializePlanState({
          ...planState({ hall, later: { ...task(PLAN_ROOT, 'Later', '50'), fingerprint: 'f3' } }, {}),
          pruneOwed: [hall.file, `${PLAN_ROOT}/undated/Print flyers.md`],
        }),
        [open.file]: '# Book the venue',
        [hall.file]: '# Book hall',
        [`${TODO_ROOT}/undated/Send invites.md`]: '# Send invites',
        [`${PLAN_ROOT}/undated/Print flyers.md`]: '# Print flyers',
      },
    });
    await prune(files);

    expect([...files.written.keys()].filter((path) => path.endsWith('.md')).toSorted(compareText)).toStrictEqual([hall.file, open.file].toSorted(compareText));
  });

  it('a Planner task completed before the limit is deleted with its line of the board, and an open one stays', async () => {
    const tasks = { done: { ...task(PLAN_ROOT, 'Print flyers', '100'), fingerprint: 'f1' }, open: { ...task(PLAN_ROOT, 'Book hall', '50'), fingerprint: 'f2' } };
    const board = '| Lane | Task |\n|---|---|\n| Done | [Print flyers](<undated/Print flyers.md>) |\n| Doing | [Book hall](<undated/Book hall.md>) |\n';
    const files = createFilesFake({
      texts: {
        [`${PLAN_ROOT}/.sync-state.json`]: serializePlanState(planState(tasks, { done: { completed: '2026-10-01' } })),
        [tasks.done.file]: '# Print flyers',
        [tasks.open.file]: '# Book hall',
        [`${PLAN_ROOT}/_board.md`]: board,
      },
    });
    const outcome = await prune(files);

    expect(files.written.has(tasks.done.file)).toBe(false);
    expect(files.written.has(tasks.open.file)).toBe(true);
    expect(files.written.get(`${PLAN_ROOT}/_board.md`)).toBe('| Lane | Task |\n|---|---|\n| Doing | [Book hall](<undated/Book hall.md>) |\n');
    expect(outcome).toMatchObject({ ok: true, value: [{ source: 'Launch', pruned: 1, kept: 0 }] });
  });
});
