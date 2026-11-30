import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { FilesError } from './ports/files.ts';
import type { SourceRun } from './sync-site.ts';
import { createWriteChangeFile } from './write-change-file.ts';

const STARTED = '2026-11-17T09:00:02.123Z';
const FILE = 'kb/_runs/2026-11-17T09-00-02.123Z/changes.jsonl';

const newThread: Change = {
  sourceKind: 'mailbox',
  source: 'Mailbox',
  key: 'a3f9c1e0d2',
  kind: 'added',
  what: ['new_message'],
  who: 'other',
  when: '2026-11-17T08:41:10Z',
  path: 'Mailbox/threads/2026-11-12-a3f9c1e0d2-budget/budget.md',
  threadId: 'a3f9c1e0d2',
  newMessageIds: ['m1'],
  removedMessageIds: [],
  folder: 'Inbox',
  previousFolder: null,
};

const sourceRun = (over: Partial<SourceRun> = {}): SourceRun => ({
  id: 'me',
  source: 'Mailbox',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  ...over,
});

type Written = { readonly path: string | undefined; readonly files: FilesFake; readonly removed: ReadonlyArray<string>; readonly logger: LoggerFake };

const write = async (
  ran: ReadonlyArray<SourceRun>,
  options: { dryRun?: boolean; folders?: ReadonlyArray<string>; failRemove?: boolean; failWrite?: boolean } = {}
): Promise<Written> => {
  const files = createFilesFake({
    directories: { 'kb/_runs': options.folders ?? [] },
    ...(options.failWrite === true ? { failWriteWith: { kind: 'write-failed', path: FILE, message: 'read-only' } } : {}),
  });
  const removed: string[] = [];
  const logger = createLoggerFake();
  const removeFolder = async (path: string): Promise<Result<void, FilesError>> => {
    if (options.failRemove === true) return err({ kind: 'write-failed', path, message: 'busy' });
    removed.push(path);
    return ok(undefined);
  };
  const writeChangeFile = createWriteChangeFile({ files, removeFolder, logger, kbRoot: 'kb' });
  const path = await writeChangeFile({ startedAt: STARTED, ran, dryRun: options.dryRun ?? false, keepDays: 7 });
  return { path, files, removed, logger };
};

const linesOf = (files: FilesFake): ReadonlyArray<unknown> =>
  (files.written.get(FILE) ?? '')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);

describe('one file naming each item a run changed', () => {
  it('a run whose mailbox wrote one new thread writes one line under the folder of its start time, and answers with that path', async () => {
    const { path, files } = await write([sourceRun({ changes: [newThread] })]);
    expect(path).toBe(FILE);
    expect(linesOf(files)).toEqual([
      {
        run: STARTED,
        source_kind: 'mailbox',
        source: 'Mailbox',
        key: 'a3f9c1e0d2',
        kind: 'added',
        what: ['new_message'],
        who: 'other',
        when: '2026-11-17T08:41:10Z',
        path: 'Mailbox/threads/2026-11-12-a3f9c1e0d2-budget/budget.md',
        previous_path: null,
        archive_path: null,
        thread_id: 'a3f9c1e0d2',
        new_message_ids: ['m1'],
        removed_message_ids: [],
        folder: 'Inbox',
        previous_folder: null,
      },
    ]);
  });

  it('the rows of two sources come in the order the sources ran, one object a line, null for each common field a source does not give', async () => {
    const flagged: Change = { sourceKind: 'mailbox', source: 'Mailbox', key: 'b7', kind: 'updated', what: ['flag'], who: 'unknown' };
    const task: Change = { sourceKind: 'todo', source: 'Tasks', key: 't1', kind: 'removed', what: [], who: 'unknown', archivePath: '_archive/2026-11-17/Tasks/t1.md' };
    const { files } = await write([sourceRun({ changes: [flagged] }), sourceRun({ id: 'list-1', source: 'Tasks' }), sourceRun({ id: 'list-2', source: 'Tasks', changes: [task] })]);
    expect(files.written.get(FILE)?.endsWith('\n')).toBe(true);
    expect(linesOf(files)).toEqual([
      {
        run: STARTED,
        source_kind: 'mailbox',
        source: 'Mailbox',
        key: 'b7',
        kind: 'updated',
        what: ['flag'],
        who: 'unknown',
        when: null,
        path: null,
        previous_path: null,
        archive_path: null,
      },
      {
        run: STARTED,
        source_kind: 'todo',
        source: 'Tasks',
        key: 't1',
        kind: 'removed',
        what: [],
        who: 'unknown',
        when: null,
        path: null,
        previous_path: null,
        archive_path: '_archive/2026-11-17/Tasks/t1.md',
      },
    ]);
  });

  it('a run in which no source changed anything writes no file and answers with nothing', async () => {
    const { path, files } = await write([sourceRun(), sourceRun({ changes: [] })]);
    expect(path).toBeUndefined();
    expect(files.writeLog).toStrictEqual([]);
  });

  it('a dry run writes no file and deletes no folder', async () => {
    const { path, files, removed } = await write([sourceRun({ changes: [newThread] })], { dryRun: true, folders: ['2026-11-01T09-00-00.000Z'] });
    expect(path).toBeUndefined();
    expect(files.writeLog).toStrictEqual([]);
    expect(removed).toStrictEqual([]);
  });

  it('keeping 7 days, a run on 17 Nov deletes the folders started before 10 Nov at the same time, and leaves the rest and any folder that is not a run', async () => {
    const folders = ['2026-11-01T09-00-00.000Z', '2026-11-10T09-00-02.122Z', '2026-11-10T09-00-02.123Z', '2026-11-16T09-00-00.000Z', 'notes'];
    const { removed } = await write([sourceRun({ changes: [newThread] })], { folders });
    expect(removed).toEqual(['kb/_runs/2026-11-01T09-00-00.000Z', 'kb/_runs/2026-11-10T09-00-02.122Z']);
  });

  it('a run that changed nothing still deletes the folders past the days kept', async () => {
    const { path, removed } = await write([sourceRun()], { folders: ['2026-11-01T09-00-00.000Z'] });
    expect(path).toBeUndefined();
    expect(removed).toEqual(['kb/_runs/2026-11-01T09-00-00.000Z']);
  });

  it('a folder that cannot be deleted is logged by its name, and the run still answers with its file', async () => {
    const { path, logger } = await write([sourceRun({ changes: [newThread] })], { folders: ['2026-11-01T09-00-00.000Z'], failRemove: true });
    expect(path).toBe(FILE);
    expect(logger.calls).toEqual([{ level: 'warn', event: 'runs.unremoved', meta: { folder: '2026-11-01T09-00-00.000Z', cause: 'write-failed' } }]);
  });

  it('a change file that cannot be written is logged, and the run answers with no path', async () => {
    const { path, logger } = await write([sourceRun({ changes: [newThread] })], { failWrite: true });
    expect(path).toBeUndefined();
    expect(logger.calls).toEqual([{ level: 'warn', event: 'changes.unwritten', meta: { cause: 'write-failed' } }]);
  });
});
