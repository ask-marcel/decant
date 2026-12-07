import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { emptyTeamState, serializeTeamState, withPost } from '../domain/team-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const ROOT = 'kb/Teams/Northwind';
const STATE = `${ROOT}/.sync-state.json`;
const GENERAL = '19:gen@thread.tacv2';
const RANDOM = '19:ran@thread.tacv2';
const OLD = `${ROOT}/General/2026-09-01/Post a.md`;
const FRESH = `${ROOT}/General/2026-12-01/Post b.md`;
const sources: ReadonlyArray<SyncedSource> = [{ kind: 'team', id: 't1', name: 'Northwind', lastRun: '', fileCount: 0 }];

const held = withPost(
  withPost(emptyTeamState('t1', 'Northwind'), GENERAL, 'General', 'a', { file: OLD, lastModified: '2026-09-02T09:00:00Z', title: 'Post a' }),
  GENERAL,
  'General',
  'b',
  { file: FRESH, lastModified: '2026-12-01T09:00:00Z', title: 'Post b' }
);

const storeOf = (): FilesFake =>
  createFilesFake({ texts: { [STATE]: serializeTeamState(held), [OLD]: '# Post a', [FRESH]: '# Post b', [`${ROOT}/General/_index.md`]: '# General\n' } });

type Pruned = {
  readonly rows: ReadonlyArray<Change>;
  readonly outcome: Awaited<ReturnType<ReturnType<typeof createPrune>>>;
  readonly disk: PruneDiskFake;
  readonly logger: LoggerFake;
};

const prune = async (files: FilesFake, dryRun = false, listed: ReadonlyArray<SyncedSource> = sources): Promise<Pruned> => {
  const rows: Change[] = [];
  const disk = createPruneDiskFake(files);
  const logger = createLoggerFake();
  const outcome = await createPrune({
    files,
    disk,
    logger,
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(listed),
    owesDelete: async () => undefined,
  })({
    days: 7,
    dryRun,
    skip: [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, outcome, disk, logger };
};

describe('pruning a team', () => {
  it('a post older than the limit goes, one row says so, the state keeps the mark, and the page of the channel loses its line', async () => {
    const files = storeOf();
    const { rows } = await prune(files);
    const saved = JSON.parse(files.written.get(STATE) ?? '{}');

    expect(files.written.has(OLD)).toBe(false);
    expect(files.written.has(FRESH)).toBe(true);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.kind, row.path])).toEqual([
      ['team', 'Northwind', 'a', 'pruned', 'Teams/Northwind/General/2026-09-01/Post a.md'],
    ]);
    expect(Object.keys(saved.channels[GENERAL].posts)).toStrictEqual(['b']);
    expect([saved.prunedBefore, saved.pruneOwed]).toStrictEqual(['2026-11-25', undefined]);
    expect(files.written.get(`${ROOT}/General/_index.md`)).toContain('Post b');
    expect(files.written.get(`${ROOT}/General/_index.md`)).not.toContain('Post a');
  });

  it('a dry run deletes nothing, writes no row and leaves the state as it was', async () => {
    const files = storeOf();
    const before = new Map(files.written);
    const { rows, outcome } = await prune(files, true);

    expect(files.written).toEqual(before);
    expect(rows).toStrictEqual([]);
    expect(outcome.ok && outcome.value.map((source) => source.lines)).toEqual([
      [{ action: 'prune', path: 'Teams/Northwind/General/2026-09-01/Post a.md', why: 'last activity 2026-09-02' }],
    ]);
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a note a post holds again', async () => {
    const general = withPost(
      withPost(emptyTeamState('t1', 'Northwind'), GENERAL, 'General', 'b', { file: FRESH, lastModified: '2026-12-01T09:00:00Z', title: 'Post b' }),
      GENERAL,
      'General',
      'c',
      { file: `${ROOT}/General/2026-12-01/Post c.md`, lastModified: '2026-12-01T10:00:00Z', title: 'Post c' }
    );
    const left = withPost(general, RANDOM, 'Random', 'd', { file: `${ROOT}/Random/2026-12-01/Post d.md`, lastModified: '2026-12-01T09:00:00Z', title: 'Post d' });
    const files = createFilesFake({
      texts: { [STATE]: serializeTeamState({ ...left, prunedBefore: '2026-11-25', pruneOwed: [OLD, FRESH] }), [OLD]: '# Post a', [FRESH]: '# Post b' },
    });
    const { disk, rows } = await prune(files);

    expect(disk.removed).toStrictEqual([OLD]);
    expect(files.written.get(FRESH)).toBe('# Post b');
    expect(rows).toHaveLength(0);
    expect(JSON.parse(files.written.get(STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('a team with no state file is passed over, and a group of the same name is not pruned as a team', async () => {
    const files = storeOf();
    const { rows, outcome } = await prune(files, false, [
      { kind: 'team', id: 't2', name: 'Contoso', lastRun: '', fileCount: 0 },
      { kind: 'group', id: 'g1', name: 'Northwind', lastRun: '', fileCount: 0 },
    ]);

    expect(outcome).toEqual(ok([]));
    expect(rows).toStrictEqual([]);
    expect(files.written.has(OLD)).toBe(true);
  });

  it('a channel page that does not write gives a warning, and the page of a channel that lost no post is not written again', async () => {
    const two = withPost(held, RANDOM, 'Random', 'd', { file: `${ROOT}/Random/2026-12-01/Post d.md`, lastModified: '2026-12-01T09:00:00Z', title: 'Post d' });
    const files = createFilesFake({
      texts: { [STATE]: serializeTeamState(two), [OLD]: '# Post a', [FRESH]: '# Post b', [`${ROOT}/General/_index.md`]: '# General\n', [`${ROOT}/Random/_index.md`]: '# Random\n' },
      failWritesMatching: 'General/_index.md',
    });
    const { logger } = await prune(files);

    expect(logger.calls).toContainEqual({ level: 'warn', event: 'index.failed', meta: { path: `${ROOT}/General/_index.md`, cause: 'write-failed' } });
    expect(files.writeLog).not.toContain(`${ROOT}/Random/_index.md`);
    expect(files.written.has(OLD)).toBe(false);
  });
});
