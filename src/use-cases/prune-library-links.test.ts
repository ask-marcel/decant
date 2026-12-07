import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { MailboxState, ThreadRecord } from '../domain/mail-state.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import type { PruneKind } from '../domain/prune-settings.ts';
import { ok } from '../domain/result.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import type { SiteState } from '../domain/site-state.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import type { ManifestEntry } from '../domain/worklist.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const SITE = { id: 's1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' };
const ROOT = 'kb/SharePoint sites/Northwind';
const STATE = `${ROOT}/.sync-state.json`;
const LIBRARY = `${ROOT}/Documents`;
const MAILBOX = 'kb/Mailbox/.sync-state.json';
const sources: ReadonlyArray<SyncedSource> = [{ kind: 'site', ...SITE, lastRun: '', fileCount: 0 }];

const entry = (name: string, modified: string): ManifestEntry => ({ path: name, cTag: 'c1', outputs: [`${LIBRARY}/${name}`, `${LIBRARY}/${name}.md`], modified });

// A library with two old files and a new one.
const site: SiteState = {
  ...emptySiteState(SITE),
  drives: {
    d1: {
      name: 'Documents',
      pending: [],
      retry: {},
      items: { a: entry('Budget.xlsx', '2026-09-01T09:00:00Z'), c: entry('Costs.xlsx', '2026-09-02T09:00:00Z'), b: entry('Plan.docx', '2026-12-01T09:00:00Z') },
    },
  },
};

const message = (id: string, received: string): MessageRecord => ({
  ...{ id, received, subject: 'Budget 2027', to: [], cc: [], folder: 'Inbox', folderId: 'inbox', flag: 'notFlagged', importance: 'normal', categories: [] },
  ...{ draft: false, internetMessageId: `<${id}@contoso.example>`, preview: '', attachments: [], linked: [] },
});

const thread = (folder: string, received: string, links: Readonly<Record<string, string>>): ThreadRecord => ({
  folder,
  conversationIds: [`conv-${folder}`],
  file: `threads/${folder}/note.md`,
  messageIds: ['m1'],
  lastMessage: received,
  attachments: [],
  inlineImages: [],
  messages: [message(`m-${folder}`, received)],
  links,
});

// A new thread that links to the budget, and an old thread that links to the costs.
const mailbox: MailboxState = {
  ...emptyMailboxState(),
  threads: { t1: thread('2026-12-01-budget', '2026-12-01T09:00:00Z', { 'd1:a': 'Budget.xlsx' }), t2: thread('2026-09-01-costs', '2026-09-01T09:00:00Z', { 'd1:c': 'Costs.xlsx' }) },
};

const storeOf = (mail?: string, more: Readonly<Record<string, string>> = {}): FilesFake => {
  const outputs = Object.values(site.drives['d1']?.items ?? {}).flatMap((one) => one.outputs);
  const notes = Object.values(mailbox.threads).map((one) => `kb/Mailbox/${one.file}`);
  const texts = { [STATE]: serializeSiteState(site), ...Object.fromEntries([...outputs, ...notes].map((path) => [path, 'text'])), ...more };
  return createFilesFake({ texts: mail === undefined ? texts : { ...texts, [MAILBOX]: mail } });
};

type Options = { readonly dryRun?: boolean; readonly skip?: ReadonlyArray<PruneKind>; readonly sources?: ReadonlyArray<SyncedSource> };

// The lines the prune gives for the library.
const prune = async (files: FilesFake, options: Options = {}): Promise<ReadonlyArray<unknown>> => {
  const outcome = await createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(options.sources ?? sources),
    owesDelete: async () => undefined,
  })({ days: 7, dryRun: options.dryRun ?? false, skip: options.skip ?? [], keepFolders: [], keepList: new Set() });
  return outcome.ok ? outcome.value.filter((source) => source.source === 'Northwind').flatMap((source) => source.lines) : [];
};

const budgetKept = { action: 'keep', path: 'SharePoint sites/Northwind/Documents/Budget.xlsx.md', why: 'linked from Mailbox/threads/2026-12-01-budget/note.md' };
const costsPruned = { action: 'prune', path: 'SharePoint sites/Northwind/Documents/Costs.xlsx.md', why: 'last change 2026-09-02' };

describe('the links to a library file', () => {
  it('a file a thread that stays links to stays, and a file linked only from a thread the prune deletes goes', async () => {
    const files = storeOf(serializeMailboxState(mailbox));
    const lines = await prune(files);

    expect(lines).toEqual([budgetKept, costsPruned]);
    expect([files.written.has(`${LIBRARY}/Budget.xlsx.md`), files.written.has(`${LIBRARY}/Costs.xlsx.md`)]).toStrictEqual([true, false]);
  });

  it('a dry run counts the threads it would delete as gone', async () => {
    const lines = await prune(storeOf(serializeMailboxState(mailbox)), { dryRun: true });

    expect(lines).toEqual([budgetKept, costsPruned]);
  });

  it('a mailbox left out of the prune keeps each of its threads, so each of its links counts', async () => {
    const lines = await prune(storeOf(serializeMailboxState(mailbox)), { skip: ['mailbox'] });

    expect(lines).toEqual([budgetKept, { ...costsPruned, action: 'keep', why: 'linked from Mailbox/threads/2026-09-01-costs/note.md' }]);
  });

  it('a mailbox state that does not read keeps each file of the library, as links not known', async () => {
    const files = storeOf('{"version": 1');
    const lines = await prune(files);

    expect(lines).toEqual([
      { action: 'keep', path: 'SharePoint sites/Northwind/Documents/Budget.xlsx.md', why: 'links not known' },
      { action: 'keep', path: 'SharePoint sites/Northwind/Documents/Costs.xlsx.md', why: 'links not known' },
    ]);
    expect(files.written.has(`${LIBRARY}/Budget.xlsx.md`)).toBe(true);
  });
});

describe('the links of the other sources', () => {
  it('a file linked from a group thread that stays is kept, and so is a file linked from a chat day that stays', async () => {
    const group = {
      ...emptyGroupState('g1', 'Sales'),
      threads: {
        t1: {
          ...{ folder: '2026-12-01-budget', conversationIds: ['c1'], file: 'threads/2026-12-01-budget/note.md', messageIds: ['p1'], lastMessage: '2026-12-01T09:00:00Z' },
          ...{ attachments: [], inlineImages: [], links: { 'd1:a': 'Budget.xlsx' } },
        },
      },
    };
    const chats = {
      ...emptyChatsState(),
      chats: {
        c1: {
          ...{ name: 'Budget', folder: 'Budget', kind: 'group' as const, lastMessageAt: '2026-12-01T09:00:00Z' },
          days: { '2026-12-01': { file: 'kb/Chats/Budget/2026-12-01.md', hash: 'h', messages: 1, links: { 'd1:c': 'Costs.xlsx' } } },
        },
      },
    };
    const files = storeOf(undefined, { 'kb/Group inboxes/Sales/.sync-state.json': serializeGroupState(group), 'kb/Chats/.sync-state.json': serializeChatsState(chats) });
    const lines = await prune(files, { sources: [...sources, { kind: 'group', id: 'g1', name: 'Sales', lastRun: '', fileCount: 0 }] });

    expect(lines).toEqual([
      { ...budgetKept, why: 'linked from Group inboxes/Sales/threads/2026-12-01-budget/note.md' },
      { ...costsPruned, action: 'keep', why: 'linked from Chats/Budget/2026-12-01.md' },
    ]);
  });

  it('a group inbox state or a chats state that does not read keeps each file, as links not known', async () => {
    const withGroup = [...sources, { kind: 'group' as const, id: 'g1', name: 'Sales', lastRun: '', fileCount: 0 }];
    const unknown = [
      { action: 'keep', path: 'SharePoint sites/Northwind/Documents/Budget.xlsx.md', why: 'links not known' },
      { action: 'keep', path: 'SharePoint sites/Northwind/Documents/Costs.xlsx.md', why: 'links not known' },
    ];

    expect(await prune(storeOf(undefined, { 'kb/Group inboxes/Sales/.sync-state.json': '{"version": 1' }), { sources: withGroup })).toEqual(unknown);
    expect(await prune(storeOf(undefined, { 'kb/Chats/.sync-state.json': '{"version": 1' }))).toEqual(unknown);
  });
});
