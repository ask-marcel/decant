import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { ok } from '../domain/result.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncChats } from './sync-chats.ts';

const CHAT_ID = '19:aaa111@thread.v2';
const STATE_PATH = 'kb/Chats/.sync-state.json';

const chat = (lastMessageAt: string): Chat => ({ id: CHAT_ID, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt });

const message = (id: string, sent: string): ChatMessage => ({ id, author: 'Jane Doe', sent, text: `message ${id}`, files: [], pictures: 0, webUrl: '', mine: false });

// The chats after a prune on 2 December with 7 days left: the one old day of the chat is gone, and its
// record has no day left, so the chat is read whole again.
const pruned = (lastMessageAt: string, since?: string): ChatsState => ({
  ...emptyChatsState(),
  follow: 'all',
  prunedBefore: '2026-11-25',
  chats: { [CHAT_ID]: { name: 'Budget review', folder: 'Budget review', kind: 'group', lastMessageAt, ...(since === undefined ? {} : { since }), days: {} } },
});

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: ChatsState };

const sync = async (state: ChatsState, messages: ReadonlyArray<ChatMessage>, since?: string): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeChatsState(state) } });
  const drive = createDriveReaderFake();
  const clock = createClockFake('2026-12-03T09:00:00Z');
  const logger = createLoggerFake();
  const rows: Change[] = [];
  const syncChats = createSyncChats({
    reader: createChatReaderFake({ chats: [chat(messages.at(-1)?.sent ?? '')], messages: { [CHAT_ID]: messages } }),
    drive,
    files,
    clock,
    logger,
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    convertFile: createConvertFile({ reader: drive, files, clock, logger, progress: createProgressFake() }),
  });
  await syncChats({
    dryRun: false,
    concurrency: 1,
    maxBytes: 1024,
    all: true,
    ...(since === undefined ? {} : { since }),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

describe('a chat read again after a prune', () => {
  it('does not bring back a pruned day', async () => {
    const synced = await sync(pruned('2026-09-01T09:00:00Z'), [message('m1', '2026-09-01T09:00:00Z'), message('m2', '2026-12-02T09:00:00Z')]);

    expect(synced.rows.map((row) => [row.key, row.kind])).toEqual([[`${CHAT_ID}/2026-12-02`, 'added']]);
    expect(Object.keys(synced.state.chats[CHAT_ID]?.days ?? {})).toStrictEqual(['2026-12-02']);
    expect(synced.state.prunedBefore).toBe('2026-11-25');
  });

  it('a day given by hand before the day of the chat brings the old day back, and the mark goes', async () => {
    const synced = await sync(pruned('2026-09-01T09:00:00Z', '2026-11-25'), [message('m1', '2026-09-01T09:00:00Z')], '2026-08-01');

    expect(synced.rows.map((row) => [row.key, row.kind])).toEqual([[`${CHAT_ID}/2026-09-01`, 'added']]);
    expect(synced.state.prunedBefore).toBeUndefined();
  });
});
