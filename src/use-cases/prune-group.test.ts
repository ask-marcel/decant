import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const ROOT = 'kb/Group inboxes/Northwind';
const STATE = `${ROOT}/.sync-state.json`;
const sources: ReadonlyArray<SyncedSource> = [{ kind: 'group', id: 'g1', name: 'Northwind', lastRun: '', fileCount: 0 }];

const thread = (folder: string, lastMessage: string): ThreadRecord => ({
  folder,
  conversationIds: [folder],
  file: `threads/${folder}/note.md`,
  messageIds: ['p1'],
  lastMessage,
  attachments: [`${ROOT}/threads/${folder}/_attachments/Plan.pdf`],
  inlineImages: [`${ROOT}/_inline/${folder}.png`],
});

const held: GroupState = {
  ...emptyGroupState('g1', 'Northwind'),
  threads: { old: thread('2026-09-01-old', '2026-09-01T09:00:00Z'), fresh: thread('2026-12-01-fresh', '2026-12-01T09:00:00Z') },
};

const storeOf = (): FilesFake =>
  createFilesFake({
    texts: {
      [STATE]: serializeGroupState(held),
      [`${ROOT}/threads/2026-09-01-old/note.md`]: '# Old',
      [`${ROOT}/threads/2026-09-01-old/_attachments/Plan.pdf`]: 'pdf',
      [`${ROOT}/_inline/2026-09-01-old.png`]: 'png',
      [`${ROOT}/threads/2026-12-01-fresh/note.md`]: '# Fresh',
      [`${ROOT}/_inline/2026-12-01-fresh.png`]: 'png',
    },
  });

type Pruned = { readonly rows: ReadonlyArray<Change>; readonly outcome: Awaited<ReturnType<ReturnType<typeof createPrune>>>; readonly disk: PruneDiskFake };

const prune = async (files: FilesFake, dryRun = false, listed: ReadonlyArray<SyncedSource> = sources): Promise<Pruned> => {
  const rows: Change[] = [];
  const disk = createPruneDiskFake(files);
  const outcome = await createPrune({
    files,
    disk,
    logger: createLoggerFake(),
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
  return { rows, outcome, disk };
};

describe('pruning a group inbox', () => {
  it('a thread older than the limit goes with its files and its picture, one row says so, and the state keeps the mark', async () => {
    const files = storeOf();
    const { rows } = await prune(files);
    const saved = JSON.parse(files.written.get(STATE) ?? '{}');

    expect([...files.written.keys()].filter((path) => path !== STATE)).toStrictEqual([`${ROOT}/threads/2026-12-01-fresh/note.md`, `${ROOT}/_inline/2026-12-01-fresh.png`]);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.kind, row.path])).toEqual([
      ['group', 'Northwind (group inbox)', threadIdOf('old'), 'pruned', 'Group inboxes/Northwind/threads/2026-09-01-old/note.md'],
    ]);
    expect(Object.keys(saved.threads)).toStrictEqual(['fresh']);
    expect([saved.prunedBefore, saved.pruneOwed]).toStrictEqual(['2026-11-25', undefined]);
  });

  it('a dry run deletes nothing, writes no row and leaves the state as it was', async () => {
    const files = storeOf();
    const before = new Map(files.written);
    const { rows, outcome } = await prune(files, true);

    expect(files.written).toEqual(before);
    expect(rows).toStrictEqual([]);
    expect(outcome.ok && outcome.value.map((source) => source.lines)).toEqual([
      [{ action: 'prune', path: 'Group inboxes/Northwind/threads/2026-09-01-old/note.md', why: 'last post 2026-09-01' }],
    ]);
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a path a thread holds again', async () => {
    const gone = `${ROOT}/threads/2026-09-01-old/note.md`;
    const back = `${ROOT}/_inline/2026-12-01-fresh.png`;
    const left: GroupState = { ...held, threads: { fresh: thread('2026-12-01-fresh', '2026-12-01T09:00:00Z') }, prunedBefore: '2026-11-25', pruneOwed: [gone, back] };
    const files = createFilesFake({ texts: { [STATE]: serializeGroupState(left), [gone]: '# Old', [back]: 'png' } });
    const { disk, rows } = await prune(files);

    expect(disk.removed).toStrictEqual([gone]);
    expect(files.written.get(back)).toBe('png');
    expect(rows).toHaveLength(0);
    expect(JSON.parse(files.written.get(STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('a group with no state file is passed over, and a team of the same name is not pruned as a group', async () => {
    const files = storeOf();
    const { rows, outcome } = await prune(files, false, [
      { kind: 'group', id: 'g2', name: 'Contoso', lastRun: '', fileCount: 0 },
      { kind: 'team', id: 't1', name: 'Northwind', lastRun: '', fileCount: 0 },
    ]);

    expect(outcome).toEqual(ok([]));
    expect(rows).toStrictEqual([]);
    expect(files.written.has(`${ROOT}/threads/2026-09-01-old/note.md`)).toBe(true);
  });
});
