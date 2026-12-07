import { describe, expect, it } from 'bun:test';
import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import { emptyNotebookState, serializeNotebookState } from '../domain/notebook-state.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import { emptyTeamState, serializeTeamState, withPost } from '../domain/team-state.ts';
import type { Change } from '../domain/change-row.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import { emptyPlanState, serializePlanState } from '../domain/plan-state.ts';
import type { PruneKind } from '../domain/prune-settings.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { emptyTodoState, serializeTodoState } from '../domain/todo-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { StepError } from './ports/step-error.ts';
import { createPrune } from './prune.ts';
import type { SourcePruned } from './prune-steps.ts';

const MAIL_STATE = 'kb/Mailbox/.sync-state.json';
const THREAD = 'kb/Mailbox/threads/2026-09-01-old-s';
const EVENT = 'kb/Calendar/2026-09-01/Kickoff.md';
const TASK = 'kb/To Do/Tasks/undated/Send.md';
const CARD = 'kb/Planner/Launch/undated/Print.md';

const mailbox = (extra: Partial<MailboxState> = {}): MailboxState => ({
  ...emptyMailboxState(),
  threads: {
    old: {
      folder: '2026-09-01-old-s',
      conversationIds: ['c-old'],
      file: 'threads/2026-09-01-old-s/s.md',
      messageIds: ['m1'],
      lastMessage: '2026-09-01T09:00:00Z',
      attachments: [],
      inlineImages: [],
      files: [`${THREAD}/_attachments/a.pdf`],
      messages: [
        {
          id: 'm1',
          received: '2026-09-01T09:00:00Z',
          subject: 'S',
          to: [],
          cc: [],
          folder: 'Inbox',
          folderId: 'i',
          flag: 'notFlagged',
          importance: 'normal',
          categories: [],
          draft: false,
          internetMessageId: '',
          preview: '',
          attachments: [],
          linked: [],
        },
      ],
    },
  },
  ...extra,
});

const task = { file: TASK, lastModified: '2025-11-02T08:00:00Z', title: 'Send', marks: { status: 'completed' } };
const card = { file: CARD, fingerprint: 'f', title: 'Print', marks: { status: '100' } };

// A store with one old unit of each kind.
const store = (seed: FilesFakeSeed = {}, more: Readonly<Record<string, string>> = {}): FilesFake =>
  createFilesFake({
    ...seed,
    texts: {
      [MAIL_STATE]: serializeMailboxState(mailbox()),
      [`${THREAD}/s.md`]: '# old',
      [`${THREAD}/_attachments/a.pdf`]: 'pdf',
      'kb/Calendar/.sync-state.json': serializeCalendarState({
        ...emptyCalendarState(),
        events: { k: { file: EVENT, lastModified: 'x', subject: 'Kickoff', outputs: [EVENT] } },
        ages: { k: { end: '2026-09-01T10:00:00Z' } },
      }),
      [EVENT]: '# Kickoff',
      'kb/To Do/Tasks/.sync-state.json': serializeTodoState({ ...emptyTodoState('l', 'Tasks'), tasks: { t: task }, ages: { t: { completed: '2026-10-01' } } }),
      [TASK]: '# Send',
      'kb/Planner/Launch/.sync-state.json': serializePlanState({
        ...emptyPlanState({ id: 'p', title: 'Launch', groupId: 'g' }),
        tasks: { c: card },
        ages: { c: { completed: '2026-10-01' } },
      }),
      [CARD]: '# Print',
      'kb/_archive/2026-09-10/x.md': 'old',
      'kb/Picked/Files/Site/Docs/Plan.md': '# Plan',
      ...more,
    },
    directories: { 'kb/_archive': ['2026-09-10'], ...seed.directories },
  });

const SOURCES: ReadonlyArray<SyncedSource> = [
  { kind: 'todo', id: 'l', name: 'Tasks', lastRun: '', fileCount: 0 },
  { kind: 'plan', id: 'p', name: 'Launch', lastRun: '', fileCount: 0 },
];

type Ran = { readonly disk: PruneDiskFake; readonly logger: LoggerFake; readonly rows: Change[]; readonly outcome: Result<ReadonlyArray<SourcePruned>, StepError> };

const run = async (
  files: FilesFake,
  options: {
    readonly skip?: ReadonlyArray<PruneKind>;
    readonly timezone?: string;
    readonly rows?: 'refused';
    readonly sources?: ReadonlyArray<SyncedSource>;
    readonly dryRun?: boolean;
  } = {}
): Promise<Ran> => {
  const disk = createPruneDiskFake(files);
  const logger = createLoggerFake();
  const rows: Change[] = [];
  const outcome = await createPrune({
    files,
    disk,
    logger,
    kbRoot: 'kb',
    timezone: options.timezone ?? 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(options.sources ?? SOURCES),
    owesDelete: async () => undefined,
  })({
    days: 7,
    dryRun: options.dryRun ?? false,
    skip: options.skip ?? [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async (changes) => {
      if (options.rows === 'refused') return err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' });
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { disk, logger, rows, outcome };
};

const names = (outcome: Ran['outcome']): ReadonlyArray<string> => (outcome.ok ? outcome.value.map((source) => source.source) : []);

describe('a prune over every kind of source', () => {
  it('prunes each kind in its order, and a kind left out is not read', async () => {
    expect(names((await run(store())).outcome)).toStrictEqual(['Mailbox', 'Calendar', 'Tasks', 'Launch', '_archive', 'Picked']);
    const left: ReadonlyArray<readonly [PruneKind, string]> = [
      ['calendar', 'Calendar'],
      ['todo', 'Tasks'],
      ['plan', 'Launch'],
      ['archive', '_archive'],
      ['picked', 'Picked'],
    ];
    for (const [kind, name] of left) expect(names((await run(store(), { skip: [kind] })).outcome)).not.toContain(name);
  });

  it('gives the rows of the tasks with their kind of source and their list, and keeps the other tasks of the state', async () => {
    const files = store(
      {},
      {
        'kb/To Do/Tasks/.sync-state.json': serializeTodoState({
          ...emptyTodoState('l', 'Tasks'),
          tasks: { t: task, o: { ...task, file: 'kb/To Do/Tasks/undated/Open.md', marks: { status: 'notStarted' } } },
          ages: { t: { completed: '2026-10-01' } },
        }),
      }
    );
    const { rows } = await run(files, { skip: ['mailbox', 'calendar', 'archive', 'picked'] });

    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.path])).toEqual([
      ['todo', 'Tasks', 't', 'To Do/Tasks/undated/Send.md'],
      ['plan', 'Launch', 'c', 'Planner/Launch/undated/Print.md'],
    ]);
    expect(Object.keys(JSON.parse(files.written.get('kb/To Do/Tasks/.sync-state.json') ?? '{}').tasks)).toStrictEqual(['o']);
  });

  it('a source whose state will not save stops the prune, and its files stay', async () => {
    const files = store({ failWritesMatching: 'Mailbox/.sync-state.json' });
    const { outcome } = await run(files);

    expect(outcome).toEqual(err({ step: 'savePruneState', cause: 'write-failed', message: 'cannot write kb/Mailbox/.sync-state.json' }));
    expect(files.written.has(`${THREAD}/s.md`)).toBe(true);
  });

  it('rows the change file refuses stop the prune before its state and its files change', async () => {
    const files = store();
    const before = files.written.get(MAIL_STATE);
    const { outcome } = await run(files, { rows: 'refused' });

    expect(outcome.ok).toBe(false);
    expect(files.written.get(MAIL_STATE)).toBe(before);
    expect(files.written.has(`${THREAD}/s.md`)).toBe(true);
  });

  it('files owed that a unit holds again are not deleted, and the state owes nothing after', async () => {
    const files = store(
      {},
      {
        [MAIL_STATE]: serializeMailboxState(
          mailbox({ pruneOwed: [`${THREAD}/s.md`], threads: { old: { ...mailbox().threads['old'], lastMessage: '2026-12-01T09:00:00Z' } } as MailboxState['threads'] })
        ),
      }
    );
    const { disk } = await run(files, { skip: ['calendar', 'todo', 'plan', 'archive', 'picked'] });

    expect(disk.removed).toHaveLength(0);
    expect(JSON.parse(files.written.get(MAIL_STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('takes away the folders the deletes left empty, up to the folder of each source', async () => {
    const { disk } = await run(store(), { skip: ['calendar', 'todo', 'plan', 'picked'] });

    expect(disk.emptied).toEqual([
      { folder: THREAD, upTo: 'kb/Mailbox' },
      { folder: `${THREAD}/_attachments`, upTo: 'kb/Mailbox' },
      { folder: 'kb/_archive/2026-09-10', upTo: 'kb/_archive' },
    ]);
  });

  it('a day of completion stays the day it was in a zone west of UTC', async () => {
    const { outcome } = await run(store(), { timezone: 'America/New_York', dryRun: true, skip: ['mailbox', 'calendar', 'plan', 'archive', 'picked'] });

    expect(outcome.ok && outcome.value[0]?.lines).toEqual([{ action: 'prune', path: 'To Do/Tasks/undated/Send.md', why: 'completed 2026-10-01' }]);
  });

  it('a source with nothing old and nothing owed is not written again', async () => {
    const files = store();
    await run(files, { skip: ['mailbox', 'calendar', 'todo', 'plan', 'archive', 'picked'] });
    const young = store(
      {},
      { 'kb/_archive/2026-09-10/x.md': '', [MAIL_STATE]: serializeMailboxState(emptyMailboxState()), 'kb/Calendar/.sync-state.json': serializeCalendarState(emptyCalendarState()) }
    );
    const { disk } = await run(young, { skip: ['todo', 'plan', 'archive', 'picked'] });

    expect(files.writeLog).toHaveLength(0);
    expect(young.writeLog).toHaveLength(0);
    expect(disk.emptied).toHaveLength(0);
  });

  it('a state that does not read is logged with its path, and a source with no state is not', async () => {
    const { logger } = await run(store({}, { [MAIL_STATE]: '{"version": 1' }), { sources: [{ kind: 'todo', id: 'x', name: 'Absent', lastRun: '', fileCount: 0 }] });

    expect(logger.calls.filter((call) => call.event === 'prune.state-unusable')).toEqual([
      { level: 'warn', event: 'prune.state-unusable', meta: { path: MAIL_STATE, cause: "JSON Parse error: Expected '}'" } },
    ]);
  });

  it('a plan does not read the To Do list of the same name', async () => {
    const { outcome } = await run(store(), { sources: [{ kind: 'plan', id: 'p2', name: 'Tasks', lastRun: '', fileCount: 0 }], skip: ['mailbox', 'calendar', 'archive', 'picked'] });

    expect(names(outcome)).toStrictEqual([]);
  });
});

describe('the pages a prune changes', () => {
  it('an agenda and a task page with no line of a pruned note are not written again, and pages that will not save are logged', async () => {
    const agenda = `${JSON.stringify({ event_id: 'other', series_id: null, start: 's', end: 'e', subject: 'S', my_response: '', cancelled: false, note: 'Calendar/2026-12-01/Other.md' })}\n`;
    const files = store({}, { 'kb/Calendar/_agenda.jsonl': agenda, 'kb/To Do/Tasks/_index.md': '- [Other](undated/Other.md)\n' });
    await run(files);

    expect(files.writeLog.filter((path) => path === 'kb/Calendar/_agenda.jsonl' || path === 'kb/To Do/Tasks/_index.md')).toHaveLength(0);

    const failing = store(
      { failWritesMatching: '_' },
      { 'kb/Calendar/_agenda.jsonl': agenda.replace('Other.md', 'Kickoff.md').replace('2026-12-01', '2026-09-01'), 'kb/To Do/Tasks/_index.md': '- [Send](undated/Send.md)\n' }
    );
    const { logger } = await run(failing, { skip: ['mailbox', 'plan', 'archive', 'picked'] });

    expect(logger.calls.filter((call) => call.level === 'warn').map((call) => call.event)).toEqual(['agenda.failed', 'index.failed']);
  });
});

// One old unit of each kind that part 2 prunes, each with its state. The notebook state owes a path
// outside the knowledge base, as a state copied from elsewhere can: the disk refuses its delete, as the
// guard of the real disk does, and the file stays.
const OUTSIDE = 'outside/precious.md';
const PART_TWO: ReadonlyArray<SyncedSource> = [
  { kind: 'group', id: 'g1', name: 'Sales', lastRun: '', fileCount: 0 },
  { kind: 'team', id: 't1', name: 'Design', lastRun: '', fileCount: 0 },
  { kind: 'notebook', id: 'n1', name: 'Field notes', lastRun: '', fileCount: 0 },
  { kind: 'site', id: 's1', name: 'Northwind', lastRun: '', fileCount: 0, webUrl: 'https://tenant.sharepoint.com/sites/northwind' },
  { kind: 'site', id: 's2', name: 'Roadmap', lastRun: '', fileCount: 0, webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_roadmap' },
];

const library = (site: SyncedSource, root: string): Readonly<Record<string, string>> => ({
  [`${root}/.sync-state.json`]: serializeSiteState({
    ...emptySiteState({ id: site.id, name: site.name, webUrl: site.webUrl ?? '' }),
    drives: {
      d1: {
        name: 'Documents',
        pending: [],
        retry: {},
        items: { a: { path: 'Old.docx', cTag: 'c', outputs: [`${root}/Documents/Old.docx.md`], modified: '2026-09-01T09:00:00Z' } },
      },
    },
  }),
  [`${root}/Documents/Old.docx.md`]: '# Old',
});

const partTwo = (): FilesFake =>
  createFilesFake({
    texts: {
      'kb/Group inboxes/Sales/.sync-state.json': serializeGroupState({
        ...emptyGroupState('g1', 'Sales'),
        threads: {
          old: { folder: 'old', conversationIds: ['c'], file: 'threads/old/note.md', messageIds: ['p1'], lastMessage: '2026-09-01T09:00:00Z', attachments: [], inlineImages: [] },
        },
      }),
      'kb/Group inboxes/Sales/threads/old/note.md': '# Old',
      'kb/Chats/.sync-state.json': serializeChatsState({
        ...emptyChatsState(),
        chats: {
          c1: {
            name: 'Budget',
            folder: 'Budget',
            kind: 'group',
            lastMessageAt: '2026-09-01T09:00:00Z',
            days: { '2026-09-01': { file: 'kb/Chats/Budget/2026-09-01.md', hash: 'h', messages: 1 } },
          },
        },
      }),
      'kb/Chats/Budget/2026-09-01.md': '# 1 September',
      'kb/Teams/Design/.sync-state.json': serializeTeamState(
        withPost(emptyTeamState('t1', 'Design'), '19:gen', 'General', 'a', {
          file: 'kb/Teams/Design/General/2026-09-01/Post a.md',
          lastModified: '2026-09-01T09:00:00Z',
          title: 'Post a',
        })
      ),
      'kb/Teams/Design/General/2026-09-01/Post a.md': '# Post a',
      'kb/OneNote/Field notes/.sync-state.json': serializeNotebookState({
        ...emptyNotebookState({ id: 'n1', name: 'Field notes', webUrl: '', site: undefined }),
        pages: { p1: { file: 'kb/OneNote/Field notes/Visits/Old.md', lastModified: '2026-09-01T09:00:00Z', title: 'Old', section: 's' } },
        pruneOwed: [OUTSIDE],
      }),
      'kb/OneNote/Field notes/Visits/Old.md': '# Old',
      ...library(PART_TWO[3] as SyncedSource, 'kb/SharePoint sites/Northwind'),
      ...library(PART_TWO[4] as SyncedSource, 'kb/Loop workspaces/Roadmap'),
      [OUTSIDE]: 'not part of the knowledge base',
    },
  });

const pruneAll = async (files: FilesFake, skip: ReadonlyArray<PruneKind> = []): Promise<Ran['outcome']> =>
  createPrune({
    files,
    disk: createPruneDiskFake(files, { busy: [OUTSIDE] }),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(PART_TWO),
    owesDelete: async () => undefined,
  })({ days: 7, dryRun: false, skip, keepFolders: [], keepList: new Set() });

describe('a prune over every kind of part 2', () => {
  it('prunes each kind in its order, a kind left out is not read, and a path outside the knowledge base that a state owes is refused and stays', async () => {
    const files = partTwo();
    const outcome = await pruneAll(files);

    expect(outcome.ok && outcome.value.map((source) => [source.source, source.pruned, source.stuck])).toEqual([
      ['Sales', 1, 0],
      ['Chats', 1, 0],
      ['Design', 1, 0],
      ['Field notes', 1, 1],
      ['Northwind', 1, 0],
      ['Roadmap', 1, 0],
    ]);
    expect(files.written.get(OUTSIDE)).toBe('not part of the knowledge base');
    const left: ReadonlyArray<readonly [PruneKind, string]> = [
      ['group', 'Sales'],
      ['chats', 'Chats'],
      ['team', 'Design'],
      ['notebook', 'Field notes'],
    ];
    for (const [kind, name] of left) expect(names(await pruneAll(partTwo(), [kind]))).not.toContain(name);
  });
});
