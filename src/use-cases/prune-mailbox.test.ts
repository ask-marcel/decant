import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { MailboxState, ThreadRecord } from '../domain/mail-state.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { keepKey } from '../domain/prune-rule.ts';
import { ok } from '../domain/result.ts';
import type { NotPutAside } from './put-aside.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake, PruneDiskFakeSeed } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';
import type { PruneInput } from './prune.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const PICTURE = 'kb/Mailbox/_inline/3f2a.png';

const message = (id: string, received: string, marks: Partial<MessageRecord> = {}): MessageRecord => ({
  id,
  received,
  subject: 'Budget 2027',
  to: [],
  cc: [],
  folder: 'Inbox',
  folderId: 'inbox',
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  draft: false,
  internetMessageId: `<${id}@contoso.example>`,
  preview: '',
  attachments: [],
  linked: [],
  ...marks,
});

// A thread of the mailbox with its note, one attachment, one linked file, and the messages given.
const thread = (threadId: string, messages: ReadonlyArray<MessageRecord> | undefined, extra: Partial<ThreadRecord> = {}): ThreadRecord => {
  const folder = `2026-09-01-${threadId}-budget`;
  return {
    folder,
    conversationIds: [`conv-${threadId}`],
    file: `threads/${folder}/budget.md`,
    messageIds: (messages ?? []).map((one) => one.id),
    lastMessage: messages?.at(-1)?.received ?? '2026-09-01T09:00:00Z',
    attachments: [`kb/Mailbox/threads/${folder}/_attachments/Budget.pdf`],
    inlineImages: [],
    files: [`kb/Mailbox/threads/${folder}/_attachments/Budget.pdf`, `kb/Mailbox/threads/${folder}/_linked/Plan.docx.md`],
    messages,
    ...extra,
  };
};

const stateOf = (threads: Readonly<Record<string, ThreadRecord>>, extra: Partial<MailboxState> = {}): MailboxState => ({
  ...emptyMailboxState(),
  threads,
  conversations: Object.fromEntries(Object.entries(threads).map(([threadId]) => [`conv-${threadId}`, { threadId, root: `<${threadId}@contoso.example>` }])),
  ...extra,
});

// Every file each thread holds, on the fake disk, beside the state.
const diskOf = (state: MailboxState, more: Readonly<Record<string, string>> = {}): FilesFake => {
  const texts: Record<string, string> = { [STATE]: serializeMailboxState(state), ...more };
  for (const record of Object.values(state.threads)) {
    texts[`kb/Mailbox/${record.file}`] = `# ${record.folder}`;
    for (const path of [...(record.files ?? []), ...record.inlineImages]) texts[path] = 'bytes';
  }
  return createFilesFake({ texts });
};

type Pruned = {
  readonly files: FilesFake;
  readonly disk: PruneDiskFake;
  readonly rows: Change[];
  readonly owed: NotPutAside[];
  readonly outcome: Awaited<ReturnType<ReturnType<typeof createPrune>>>;
};

const prune = async (files: FilesFake, input: Partial<PruneInput> = {}, seed: PruneDiskFakeSeed = {}): Promise<Pruned> => {
  const disk = createPruneDiskFake(files, seed);
  const rows: Change[] = [];
  const owed: NotPutAside[] = [];
  const run = createPrune({
    files,
    disk,
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok([]),
    owesDelete: async (missed) => {
      owed.push(...missed);
    },
  });
  const outcome = await run({
    days: 7,
    dryRun: false,
    skip: [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
    ...input,
  });
  return { files, disk, rows, owed, outcome };
};

const savedState = (files: FilesFake): MailboxState => JSON.parse(files.written.get(STATE) ?? '{}');

const OLD = thread('a3f9c1e0d2', [message('m1', '2026-10-01T09:00:00Z'), message('m2', '2026-10-02T09:00:00Z')]);
const OLD_FOLDER = 'kb/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget';

describe('pruning the threads of the mailbox', () => {
  it('a thread whose last message is older than the limit is deleted with its note, its files and its lines in the indexes', async () => {
    const { files, outcome } = await prune(diskOf(stateOf({ a3f9c1e0d2: OLD })));

    expect([...files.written.keys()].filter((path) => path.startsWith(OLD_FOLDER))).toHaveLength(0);
    expect(savedState(files).threads).toEqual({});
    expect(savedState(files).conversations).toEqual({});
    expect(savedState(files).prunedBefore).toBe('2026-11-25');
    expect(savedState(files).pruneOwed).toBeUndefined();
    for (const index of ['threads', 'messages', 'attachments', 'links']) expect(files.written.get(`kb/Mailbox/_meta/${index}.jsonl`)).not.toContain('a3f9c1e0d2');
    expect(files.written.get('kb/Mailbox/_index.md')).not.toContain('budget.md');
    expect(outcome).toMatchObject({ ok: true, value: [{ source: 'Mailbox', pruned: 1, kept: 0, stuck: 0 }] });
  });

  it('a thread that started before the limit and has a reply after it stays complete', async () => {
    const replied = thread('b7c2d4e6f8', [message('m1', '2026-10-01T09:00:00Z'), message('m2', '2026-11-30T09:00:00Z')]);
    const { files, disk, rows, outcome } = await prune(diskOf(stateOf({ b7c2d4e6f8: replied })));

    expect(disk.removed).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(savedState(files).threads['b7c2d4e6f8']).toEqual(replied);
    expect(outcome).toMatchObject({ ok: true, value: [{ pruned: 0, kept: 0 }] });
  });

  it('a flagged thread, a thread with a draft, a thread in a keep folder and a thread of the keep list stay, and the dry run says why', async () => {
    const state = stateOf({
      f1: thread('f1', [message('m1', '2026-10-01T09:00:00Z', { flag: 'flagged' })]),
      d1: thread('d1', [message('m2', '2026-10-01T09:00:00Z', { draft: true })]),
      k1: thread('k1', [message('m3', '2026-10-01T09:00:00Z', { folder: 'projects' })]),
      l1: thread('l1', [message('m4', '2026-10-01T09:00:00Z')]),
      o1: thread('o1', [message('m5', '2026-10-01T09:00:00Z', { flag: 'complete' })]),
    });
    const { disk, rows, outcome } = await prune(diskOf(state), { dryRun: true, keepFolders: ['Projects'], keepList: new Set([keepKey('mailbox', 'Mailbox', 'l1')]) });

    expect(disk.removed).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(outcome.ok && outcome.value[0]?.lines).toEqual([
      { action: 'keep', path: 'Mailbox/threads/2026-09-01-f1-budget/budget.md', why: 'open follow-up flag' },
      { action: 'keep', path: 'Mailbox/threads/2026-09-01-d1-budget/budget.md', why: 'unsent draft' },
      { action: 'keep', path: 'Mailbox/threads/2026-09-01-k1-budget/budget.md', why: 'in keep folder Projects' },
      { action: 'keep', path: 'Mailbox/threads/2026-09-01-l1-budget/budget.md', why: 'in the keep list' },
      { action: 'prune', path: 'Mailbox/threads/2026-09-01-o1-budget/budget.md', why: 'last message 2026-10-01' },
    ]);
    expect(outcome).toMatchObject({ ok: true, value: [{ pruned: 1, kept: 4 }] });
  });

  it('a thread written before its messages were kept, and a thread queued for a write, stay as state not known', async () => {
    const state = stateOf({ u1: thread('u1', undefined), q1: thread('q1', [message('m1', '2026-10-01T09:00:00Z')]) }, { pending: ['q1'] });
    const { disk, outcome } = await prune(diskOf(state), { dryRun: true });

    expect(disk.removed).toHaveLength(0);
    expect(outcome.ok && outcome.value[0]?.lines.map((line) => line.why)).toEqual(['state not known', 'state not known']);
  });

  it('a picture shown in a pruned thread goes only when no thread that stays shows it', async () => {
    const shared = 'kb/Mailbox/_inline/9b1c.png';
    const gone = thread('g1', [message('m1', '2026-10-01T09:00:00Z')], { inlineImages: [PICTURE, shared] });
    const kept = thread('k2', [message('m2', '2026-11-30T09:00:00Z')], { inlineImages: [shared] });
    const { files } = await prune(diskOf(stateOf({ g1: gone, k2: kept })));

    expect(files.written.has(PICTURE)).toBe(false);
    expect(files.written.has(shared)).toBe(true);
  });

  it('each pruned thread gives one pruned row with the note before the delete, no time and no archive path', async () => {
    const { rows } = await prune(diskOf(stateOf({ a3f9c1e0d2: OLD })));

    expect(rows).toStrictEqual([
      {
        sourceKind: 'mailbox',
        source: 'Mailbox',
        key: 'a3f9c1e0d2',
        kind: 'pruned',
        what: [],
        who: 'unknown',
        path: 'Mailbox/threads/2026-09-01-a3f9c1e0d2-budget/budget.md',
        threadId: 'a3f9c1e0d2',
      },
    ]);
  });

  it('a dry run deletes nothing, writes no row and no state, and gives the bytes the prune would free', async () => {
    const files = diskOf(stateOf({ a3f9c1e0d2: OLD }));
    const before = files.written.get(STATE);
    const { disk, rows, outcome } = await prune(files, { dryRun: true }, { sizes: { [`${OLD_FOLDER}/_attachments/Budget.pdf`]: 1_000_000 } });

    expect(disk.removed).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(files.written.get(STATE)).toBe(before);
    expect(outcome).toMatchObject({ ok: true, value: [{ pruned: 1, bytes: 1_000_000 + 'bytes'.length + '# 2026-09-01-a3f9c1e0d2-budget'.length }] });
  });

  it('a second prune with the same number deletes nothing and writes no row', async () => {
    const first = await prune(diskOf(stateOf({ a3f9c1e0d2: OLD })));
    const second = await prune(first.files);

    expect(second.disk.removed).toHaveLength(0);
    expect(second.rows).toHaveLength(0);
    expect(second.outcome).toMatchObject({ ok: true, value: [{ pruned: 0, bytes: 0 }] });
  });

  it('a prune that leaves the mailbox out does not read it', async () => {
    const { disk, outcome } = await prune(diskOf(stateOf({ a3f9c1e0d2: OLD })), { skip: ['mailbox'] });

    expect(disk.removed).toHaveLength(0);
    expect(outcome).toEqual(ok([]));
  });

  it('a file that will not delete is written down for the next run and counted, and the state owes nothing', async () => {
    const busy = `${OLD_FOLDER}/_attachments/Budget.pdf`;
    const { files, owed, outcome } = await prune(diskOf(stateOf({ a3f9c1e0d2: OLD })), {}, { busy: [busy] });

    expect(owed.map((one) => one.path)).toStrictEqual([busy]);
    expect(savedState(files).pruneOwed).toBeUndefined();
    expect(outcome).toMatchObject({ ok: true, value: [{ pruned: 1, stuck: 1 }] });
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a path a thread holds again', async () => {
    const back = thread('a3f9c1e0d2', [message('m9', '2026-12-01T09:00:00Z')]);
    const owedFiles = [`${OLD_FOLDER}/budget.md`, `${OLD_FOLDER}/_attachments/Old.pdf`];
    const files = diskOf(stateOf({ a3f9c1e0d2: back }, { prunedBefore: '2026-11-24', pruneOwed: owedFiles }), { [`${OLD_FOLDER}/_attachments/Old.pdf`]: 'old' });
    const { disk, rows } = await prune(files);

    expect(disk.removed).toStrictEqual([`${OLD_FOLDER}/_attachments/Old.pdf`]);
    expect(files.written.get(`${OLD_FOLDER}/budget.md`)).toBe(`# ${back.folder}`);
    expect(rows).toHaveLength(0);
    expect(savedState(files).pruneOwed).toBeUndefined();
  });

  it('a mailbox state that does not read is left as it is', async () => {
    const files = createFilesFake({ texts: { [STATE]: '{"version": 1' } });
    const { outcome } = await prune(files);

    expect(files.written.get(STATE)).toBe('{"version": 1');
    expect(outcome).toEqual(ok([]));
  });
});
