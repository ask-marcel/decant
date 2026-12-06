import { describe, expect, it } from 'bun:test';
import type { MailFolder } from '../domain/mail-folder.ts';
import { emptyMailboxState, serializeMailboxState, withFolderCursor } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import { err } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncMailbox } from './sync-mailbox.ts';

const STATE_PATH = 'kb/Mailbox/.sync-state.json';
const inbox: MailFolder = { id: 'AAMk-inbox', name: 'Inbox', childCount: 0, itemCount: 0 };
const REFUSED = { kind: 'permanent' as const, status: 403, message: 'forbidden' };

type Synced = { readonly ok: boolean; readonly calls: ReadonlyArray<string>; readonly state: MailboxState };

// A sweep of one folder with nothing new in it.
const sync = async (state: MailboxState, wellKnown: MailReaderSeed['wellKnown']): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeMailboxState(state) } });
  const reader = createMailReaderFake({ folders: [inbox], pages: [{ messages: [], skipped: 0, deltaLink: 'cursor-2' }], ...(wellKnown === undefined ? {} : { wellKnown }) });
  const syncMailbox = createSyncMailbox({
    reader,
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake('2026-12-06T10:00:00Z'),
    kbRoot: 'kb',
    timezone: 'UTC',
    renderThread: async () => err({ kind: 'permanent', message: 'no thread to render' }),
  });
  const done = await syncMailbox({ maxBytes: 1024, concurrency: 1, dryRun: false });
  return { ok: done.ok, calls: reader.calls, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

const started = withFolderCursor(emptyMailboxState(), inbox.id, inbox.name, 'cursor-1');

describe('the mailbox sync keeps the ids of the trash and the junk folder', () => {
  it('asks the id of each folder that the state does not know, and saves it', async () => {
    const synced = await sync(started, { deleteditems: 'AAMk-bin', junkemail: 'AAMk-junk' });

    expect(synced.calls).toContain('wellKnownFolderId:deleteditems');
    expect(synced.calls).toContain('wellKnownFolderId:junkemail');
    expect(synced.state.wellKnown).toStrictEqual({ deletedItems: 'AAMk-bin', junkEmail: 'AAMk-junk' });
  });

  it('with both ids in the state, it makes no call', async () => {
    const synced = await sync({ ...started, wellKnown: { deletedItems: 'AAMk-bin', junkEmail: 'AAMk-junk' } }, { deleteditems: 'AAMk-other', junkemail: 'AAMk-other' });

    expect(synced.calls.filter((call) => call.startsWith('wellKnownFolderId'))).toStrictEqual([]);
    expect(synced.state.wellKnown).toStrictEqual({ deletedItems: 'AAMk-bin', junkEmail: 'AAMk-junk' });
  });

  it('an empty folder or a failed call leaves the id unknown, and the sync ends with no failure and with its other writes', async () => {
    const synced = await sync(started, { junkemail: REFUSED });

    expect(synced.ok).toBe(true);
    expect(synced.state.wellKnown ?? {}).toStrictEqual({});
    expect(synced.state.folders[inbox.id]?.deltaLink).toBe('cursor-2');
  });
});
