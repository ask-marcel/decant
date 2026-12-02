import { describe, expect, it } from 'bun:test';
import { digestOf } from '../domain/aside-ledger.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createAsideLedger } from './aside-ledger.ts';
import type { AsideLedgerRun } from './aside-ledger.ts';
import type { RemoveFile } from './ports/files.ts';

const LEDGER = 'kb/.sync-aside.json';
const NOTE = 'kb/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget/budget.md';
const PDF = 'kb/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget/_attachments/Budget.pdf';
const OLD_COPY = 'kb/SharePoint sites/Espace Contoso/Documents/Contrat.docx.md';
const BUSY = { kind: 'write-failed' as const, path: NOTE, message: 'EBUSY: resource busy or locked' };

const ledgerOf = (text: string | undefined): Record<string, { cause: string; since: string; digest?: string; action?: string }> => JSON.parse(text ?? '{}');

type Disk = { readonly files: FilesFake; readonly deleted: string[]; readonly ledger: (at: string) => AsideLedgerRun };

// A delete that takes the file out of the fake disk, or that fails for the paths named busy.
const setUp = (seed: FilesFakeSeed, busy: ReadonlyArray<string> = []): Disk => {
  const files = createFilesFake(seed);
  const deleted: string[] = [];
  const removeFile: RemoveFile = async (path) => {
    if (busy.includes(path)) return err({ ...BUSY, path });
    deleted.push(path);
    files.written.delete(path);
    files.binary.delete(path);
    return ok(undefined);
  };
  return { files, deleted, ledger: (at) => createAsideLedger(files, { clock: createClockFake(at), kbRoot: 'kb', logger: createLoggerFake(), timezone: 'UTC', removeFile }) };
};

describe('files that a prune could not delete', () => {
  it('are written down to be deleted, with their cause and what they hold', async () => {
    const { files, ledger } = setUp({ texts: { [NOTE]: 'the budget' } });

    await ledger('2026-12-02T09:00:00Z').owesDelete([{ path: NOTE, error: BUSY }]);

    expect(ledgerOf(files.written.get(LEDGER))).toEqual({
      [NOTE]: { cause: 'write-failed: EBUSY', since: '2026-12-02T09:00:00Z', digest: digestOf('the budget'), action: 'delete' },
    });
  });

  it('are deleted at the start of the next run, not moved under the archive, and leave the ledger, while a file owed a move still moves', async () => {
    const owed = {
      [NOTE]: { cause: 'write-failed: EBUSY', since: '2026-12-01T09:00:00Z', digest: digestOf('the budget'), action: 'delete' },
      [OLD_COPY]: { cause: 'write-failed: EBUSY', since: '2026-12-01T09:00:00Z', digest: digestOf('the contract') },
    };
    const { files, deleted, ledger } = setUp({ texts: { [LEDGER]: JSON.stringify(owed), [NOTE]: 'the budget', [OLD_COPY]: 'the contract' } });

    await ledger('2026-12-02T09:00:00Z').retry();

    expect(deleted).toStrictEqual([NOTE]);
    expect(files.moves).toStrictEqual([{ from: OLD_COPY, to: 'kb/_archive/2026-12-02/SharePoint sites/Espace Contoso/Documents/Contrat.docx.md' }]);
    expect(ledgerOf(files.written.get(LEDGER))).toEqual({});
  });

  it('that still will not delete stay in the ledger to be deleted, with the day they first would not and the latest cause', async () => {
    const owed = { [PDF]: { cause: 'write-failed: EPERM', since: '2026-12-01T09:00:00Z', digest: digestOf('pdf'), action: 'delete' } };
    const { files, ledger } = setUp({ texts: { [LEDGER]: JSON.stringify(owed), [PDF]: 'pdf' } }, [PDF]);

    await ledger('2026-12-02T09:00:00Z').retry();

    expect(ledgerOf(files.written.get(LEDGER))).toEqual({ [PDF]: { cause: 'write-failed: EBUSY', since: '2026-12-01T09:00:00Z', digest: digestOf('pdf'), action: 'delete' } });
    expect(files.written.get(PDF)).toBe('pdf');
  });

  it('are not deleted when another file is at the path now, as a thread that came back writes it, and leave the ledger', async () => {
    const owed = { [NOTE]: { cause: 'write-failed: EBUSY', since: '2026-12-01T09:00:00Z', digest: digestOf('the budget'), action: 'delete' } };
    const { files, deleted, ledger } = setUp({ texts: { [LEDGER]: JSON.stringify(owed), [NOTE]: 'the budget, with a new reply' } });

    await ledger('2026-12-02T09:00:00Z').retry();

    expect(deleted).toHaveLength(0);
    expect(files.written.get(NOTE)).toBe('the budget, with a new reply');
    expect(ledgerOf(files.written.get(LEDGER))).toEqual({});
  });

  it('are named in the report of the run as files the next run deletes', async () => {
    const owed = { [NOTE]: { cause: 'write-failed: EBUSY', since: '2026-12-01T09:00:00Z', digest: digestOf('the budget'), action: 'delete' } };
    const { ledger } = setUp({ texts: { [LEDGER]: JSON.stringify(owed), [NOTE]: 'the budget' } });

    expect((await ledger('2026-12-02T09:00:00Z').stuck()).files).toEqual([
      {
        path: 'Mailbox/threads/2026-09-01-a3f9c1e0d2-budget/budget.md',
        reason: 'write-failed: EBUSY (since 2026-12-01). A prune deleted its note: the next run deletes this file',
      },
    ]);
  });

  it('stay in the ledger when the run has no way to delete a file', async () => {
    const owed = { [NOTE]: { cause: 'write-failed: EBUSY', since: '2026-12-01T09:00:00Z', digest: digestOf('the budget'), action: 'delete' } };
    const files = createFilesFake({ texts: { [LEDGER]: JSON.stringify(owed), [NOTE]: 'the budget' } });
    const ledger = createAsideLedger(files, { clock: createClockFake('2026-12-02T09:00:00Z'), kbRoot: 'kb', logger: createLoggerFake(), timezone: 'UTC' });

    await ledger.retry();

    expect(files.moves).toHaveLength(0);
    expect(ledgerOf(files.written.get(LEDGER))).toEqual(owed);
  });
});
