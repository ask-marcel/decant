import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { ok } from '../domain/result.ts';
import { emptyTodoState, serializeTodoState, withTask } from '../domain/todo-state.ts';
import type { TodoState } from '../domain/todo-state.ts';
import type { TodoTask } from '../domain/todo-task.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { createSyncTodo } from './sync-todo.ts';

const LIST = { id: 'list-1', name: 'Tasks' };
const STATE_PATH = 'kb/To Do/Tasks/.sync-state.json';

const task = (over: Partial<TodoTask> = {}): TodoTask => ({
  id: 'invites',
  title: 'Send invites',
  status: 'completed',
  importance: 'normal',
  notes: '',
  created: '2026-08-01T09:00:00Z',
  lastModified: '2026-10-01T16:20:11Z',
  due: '',
  completed: '2026-10-01',
  categories: [],
  steps: [],
  links: [],
  ...over,
});

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: TodoState };

const sync = async (state: TodoState, tasks: ReadonlyArray<TodoTask>): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeTodoState(state) } });
  const rows: Change[] = [];
  await createSyncTodo({
    reader: createTodoReaderFake({ tasks: { [LIST.id]: tasks } }),
    files,
    clock: createClockFake('2026-12-02T10:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({
    list: LIST,
    dryRun: false,
    concurrency: 1,
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

const pruned: TodoState = { ...emptyTodoState(LIST.id, LIST.name), prunedBefore: '2026-11-25' };

describe('a sync of a To Do list after a prune', () => {
  it('the next run does not bring back a task that the prune deleted', async () => {
    const { rows, state } = await sync(pruned, [task()]);

    expect(rows).toHaveLength(0);
    expect(state.tasks).toEqual({});
  });

  it('a task opened again, a task that repeats, and a task completed after the mark come back as added', async () => {
    const opened = task({ id: 'opened', title: 'Opened again', status: 'notStarted', completed: '' });
    const weekly = task({ id: 'weekly', title: 'Water the plants', repeats: true });
    const later = task({ id: 'later', title: 'Book the hall', completed: '2026-11-30' });
    const { rows } = await sync(pruned, [opened, weekly, later]);

    expect(rows.map((row) => [row.key, row.kind])).toEqual([
      ['opened', 'added'],
      ['weekly', 'added'],
      ['later', 'added'],
    ]);
  });

  it('each listed task gets its completion day and its repeat kept beside its record, with no row for a task that did not change', async () => {
    const written = {
      file: 'kb/To Do/Tasks/undated/Send invites.md',
      lastModified: '2026-10-01T16:20:11Z',
      title: 'Send invites',
      marks: { status: 'completed', due: '', content: 'x' },
    };
    const state = withTask(emptyTodoState(LIST.id, LIST.name), 'invites', written);
    const weekly = task({ id: 'weekly', title: 'Water the plants', status: 'notStarted', completed: '', repeats: true });
    const { rows, state: after } = await sync(state, [task(), weekly]);

    expect(rows.map((row) => row.key)).toEqual(['weekly']);

    expect(after.ages).toEqual({ invites: { completed: '2026-10-01' }, weekly: { repeats: true } });
  });
});
