import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatRecord, ChatsState, DayRecord } from '../domain/chat-state.ts';
import { ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const CHAT_ID = '19:aaa111@thread.v2';
const FOLDER = 'kb/Chats/Budget review';
const STATE = 'kb/Chats/.sync-state.json';

const day = (name: string): DayRecord => ({ file: `${FOLDER}/${name}.md`, hash: 'h', messages: 2, held: [`${FOLDER}/${name}/_inline/m1-chart.png`] });

const budget = (days: ChatRecord['days']): ChatRecord => ({ name: 'Budget review', folder: 'Budget review', kind: 'group', lastMessageAt: '2026-12-01T09:00:00Z', days });

const held: ChatsState = { ...emptyChatsState(), follow: 'all', chats: { [CHAT_ID]: budget({ '2026-09-01': day('2026-09-01'), '2026-12-01': day('2026-12-01') }) } };

// A second chat with one day after the limit, that a prune leaves as it is.
const PLAN_ID = '19:bbb222@thread.v2';
const planning: ChatRecord = {
  name: 'Planning',
  folder: 'Planning',
  kind: 'group',
  lastMessageAt: '2026-12-01T09:00:00Z',
  days: { '2026-12-01': { file: 'kb/Chats/Planning/2026-12-01.md', hash: 'h', messages: 1 } },
};

const TEXTS: Readonly<Record<string, string>> = {
  [STATE]: serializeChatsState(held),
  [`${FOLDER}/2026-09-01.md`]: '# 1 September',
  [`${FOLDER}/2026-09-01/_inline/m1-chart.png`]: 'png',
  [`${FOLDER}/2026-12-01.md`]: '# 1 December',
  [`${FOLDER}/2026-12-01/_inline/m1-chart.png`]: 'png',
  [`${FOLDER}/_index.md`]: '# Budget review\n',
  'kb/Chats/_index.md': '# Chats\n',
};

const storeOf = (): FilesFake => createFilesFake({ texts: TEXTS });

type Pruned = {
  readonly rows: ReadonlyArray<Change>;
  readonly outcome: Awaited<ReturnType<ReturnType<typeof createPrune>>>;
  readonly disk: PruneDiskFake;
  readonly logger: LoggerFake;
};

const prune = async (files: FilesFake, dryRun = false): Promise<Pruned> => {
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
    sources: async () => ok([]),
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

describe('pruning the chats', () => {
  it('an old day goes with its files, one row says so, the state keeps the mark, and the pages of the chats are drawn again', async () => {
    const files = storeOf();
    const { rows } = await prune(files);
    const saved = JSON.parse(files.written.get(STATE) ?? '{}');

    expect([...files.written.keys()].filter((path) => path.includes('2026-'))).toStrictEqual([`${FOLDER}/2026-12-01.md`, `${FOLDER}/2026-12-01/_inline/m1-chart.png`]);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.kind, row.path])).toEqual([
      ['chats', 'Chats', `${CHAT_ID}/2026-09-01`, 'pruned', 'Chats/Budget review/2026-09-01.md'],
    ]);
    expect(Object.keys(saved.chats[CHAT_ID].days)).toStrictEqual(['2026-12-01']);
    expect([saved.prunedBefore, saved.pruneOwed]).toStrictEqual(['2026-11-25', undefined]);
    expect(files.written.get(`${FOLDER}/_index.md`)).toContain('2026-12-01');
    expect(files.written.get(`${FOLDER}/_index.md`)).not.toContain('2026-09-01');
    expect(files.written.get('kb/Chats/_index.md')).toContain('Budget review');
  });

  it('a dry run deletes nothing, writes no row and leaves the state as it was', async () => {
    const files = storeOf();
    const before = new Map(files.written);
    const { rows, outcome } = await prune(files, true);

    expect(files.written).toEqual(before);
    expect(rows).toStrictEqual([]);
    expect(outcome.ok && outcome.value.map((source) => source.lines)).toEqual([[{ action: 'prune', path: 'Chats/Budget review/2026-09-01.md', why: 'day 2026-09-01' }]]);
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a file a day holds again', async () => {
    const gone = `${FOLDER}/2026-09-01.md`;
    const note = `${FOLDER}/2026-12-01.md`;
    const picture = `${FOLDER}/2026-12-01/_inline/m1-chart.png`;
    const left: ChatsState = {
      ...held,
      prunedBefore: '2026-11-25',
      pruneOwed: [gone, note, picture],
      chats: { [CHAT_ID]: budget({ '2026-12-01': day('2026-12-01'), '2026-12-02': day('2026-12-02') }), [PLAN_ID]: planning },
    };
    const files = createFilesFake({ texts: { [STATE]: serializeChatsState(left), [gone]: '# 1 September', [note]: '# 1 December', [picture]: 'png' } });
    const { disk, rows } = await prune(files);

    expect(disk.removed).toStrictEqual([gone]);
    expect([files.written.get(note), files.written.get(picture)]).toStrictEqual(['# 1 December', 'png']);
    expect(rows).toHaveLength(0);
    expect(JSON.parse(files.written.get(STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('a chat page that does not write gives a warning, and the page of a chat that lost no day is not written again', async () => {
    const two: ChatsState = { ...held, chats: { ...held.chats, [PLAN_ID]: planning } };
    const files = createFilesFake({
      texts: { ...TEXTS, [STATE]: serializeChatsState(two), 'kb/Chats/Planning/_index.md': '# Planning\n' },
      failWritesMatching: 'Budget review/_index.md',
    });
    const { logger } = await prune(files);

    expect(logger.calls).toContainEqual({ level: 'warn', event: 'index.failed', meta: { path: `${FOLDER}/_index.md`, cause: 'write-failed' } });
    expect(files.writeLog).not.toContain('kb/Chats/Planning/_index.md');
    expect(files.written.has(`${FOLDER}/2026-09-01.md`)).toBe(false);
  });
});
