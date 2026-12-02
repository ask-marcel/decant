import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { emptyMailboxState, serializeMailboxState, withFolderCursor } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RenderThreadInput } from './render-thread.ts';
import { FILTERED_CEILING, createSyncMailbox } from './sync-mailbox.ts';

const STATE_PATH = 'kb/Mailbox/.sync-state.json';
const inbox: MailFolder = { id: 'AAMk-inbox', name: 'Inbox', childCount: 0, itemCount: 5 };
const EXPIRED = { kind: 'permanent' as const, status: 410, message: 'SyncStateNotFound: The sync state generation is not found' };

const message = (over: Partial<MailMessage> = {}): MailMessage => ({
  id: 'm1',
  conversationId: 'conv-old',
  subject: 'Budget 2027',
  received: '2026-10-01T09:00:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
  folderId: inbox.id,
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  ...over,
});

// The state a prune on 2 December with 7 days left: the old thread is gone, its folder cursor stays.
const pruned = (extra: Partial<MailboxState> = {}): MailboxState => ({
  ...withFolderCursor(emptyMailboxState(), inbox.id, inbox.name, 'cursor-1'),
  prunedBefore: '2026-11-25',
  ...extra,
});

type Synced = { readonly inputs: ReadonlyArray<RenderThreadInput>; readonly rows: ReadonlyArray<Change>; readonly state: MailboxState };

const sync = async (state: MailboxState, reader: MailReaderSeed, since?: string): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeMailboxState(state) } });
  const inputs: RenderThreadInput[] = [];
  const rows: Change[] = [];
  const syncMailbox = createSyncMailbox({
    reader: createMailReaderFake(reader),
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake('2026-12-02T10:00:00Z'),
    kbRoot: 'kb',
    timezone: 'UTC',
    renderThread: async (input) => {
      inputs.push(input);
      const file = `threads/2026-10-01-${input.threadId}-budget/budget.md`;
      const messages = ['m1', 'm2'].map((id) => ({
        id,
        received: '2026-12-01T09:00:00Z',
        subject: 'Budget 2027',
        to: [],
        cc: [],
        folder: 'Inbox',
        folderId: inbox.id,
        flag: 'notFlagged',
        importance: 'normal',
        categories: [],
        draft: false,
        internetMessageId: '',
        preview: '',
        attachments: [],
        linked: [],
      }));
      const record = {
        folder: `2026-10-01-${input.threadId}-budget`,
        conversationIds: input.conversationIds,
        file,
        messageIds: ['m1', 'm2'],
        lastMessage: '2026-12-01T09:00:00Z',
        attachments: [],
        inlineImages: [],
        messages,
      };
      return ok({ kind: 'rendered' as const, thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  });
  await syncMailbox({
    maxBytes: 1024,
    concurrency: 1,
    dryRun: false,
    ...(since === undefined ? {} : { since }),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { inputs, rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

// The folder read from the start after Graph refused the cursor: every message of the folder.
const refusedCursor = (messages: ReadonlyArray<MailMessage>): MailReaderSeed => ({
  folders: [inbox],
  pages: [{ messages, skipped: 0, deltaLink: 'cursor-2' }],
  failCalls: { deltaFrom: EXPIRED },
});

describe('a sync of the mailbox after a prune', () => {
  it('a refused cursor reads the folder from the start and does not bring back a pruned thread', async () => {
    const { inputs, rows, state } = await sync(pruned(), refusedCursor([message(), message({ id: 'm2', received: '2026-10-02T09:00:00Z' })]));

    expect(inputs).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(state.threads).toEqual({});
    expect(state.prunedBefore).toBe('2026-11-25');
  });

  it('a folder read whole after the 4,000 messages of a day does not bring back a pruned thread', async () => {
    const many = Array.from({ length: FILTERED_CEILING }, (_unused, index) => message({ id: `n${index}`, conversationId: 'conv-new', received: '2026-11-30T09:00:00Z' }));
    const state = { ...emptyMailboxState(), prunedBefore: '2026-11-25', since: '2026-09-01' };
    const reader: MailReaderSeed = {
      folders: [inbox],
      pages: [
        { messages: many, skipped: 0, deltaLink: 'cursor-day' },
        { messages: [...many, message()], skipped: 0, deltaLink: 'cursor-all' },
      ],
    };
    const { inputs } = await sync(state, reader, '2026-09-01');

    expect(inputs.some((input) => input.conversationIds.includes('conv-old'))).toBe(false);
  });

  it('a new reply in a pruned thread brings back the whole thread, written from all its messages, with an added row', async () => {
    const reply = message({ id: 'm2', received: '2026-12-01T09:00:00Z' });
    const { inputs, rows } = await sync(pruned(), refusedCursor([message(), reply]));

    expect(inputs.map((input) => input.conversationIds)).toEqual([['conv-old']]);
    expect(rows).toEqual([expect.objectContaining({ kind: 'added', what: ['new_message'] })]);
  });

  it('a flag set again on an old message of a pruned thread brings the thread back', async () => {
    const { inputs } = await sync(pruned(), refusedCursor([message({ flag: 'flagged' })]));

    expect(inputs).toHaveLength(1);
  });

  it('a run that reaches further back than the cursors, by a day given by hand, drops the mark and gets the old thread again', async () => {
    const { inputs, state } = await sync(
      pruned({ since: '2026-11-20' }),
      { folders: [inbox], pages: [{ messages: [message()], skipped: 0, deltaLink: 'cursor-2' }] },
      '2026-09-01'
    );

    expect(inputs).toHaveLength(1);
    expect(state.prunedBefore).toBeUndefined();
  });
});
