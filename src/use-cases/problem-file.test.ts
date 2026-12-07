import { describe, expect, it } from 'bun:test';
import type { ReportNotes } from '../domain/report.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createWriteProblemFile } from './problem-file.ts';
import type { SourceRun } from './sync-site.ts';

const STARTED = '2026-11-17T09:00:02.123Z';
const PROBLEMS = 'kb/_runs/2026-11-17T09-00-02.123Z/problems.jsonl';
const NONE: ReportNotes = { skipped: [], failed: [], givenUp: [], archived: [] };
const SUMMARY = { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 1, queued: 0 };
const mailbox: SourceRun = {
  id: 'mailbox',
  kind: 'mailbox',
  source: 'Mailbox',
  summary: SUMMARY,
  notes: { ...NONE, failed: [{ path: 'Inbox/Budget.md: Budget.xlsx', reason: 'transient: timeout', messageId: 'm1' }] },
};
const site: SourceRun = {
  id: 'site!contoso',
  kind: 'site',
  source: 'Espace Contoso',
  summary: SUMMARY,
  notes: { ...NONE, failed: [{ path: 'Documents/Plan.docx', reason: 'write-failed: disk full' }] },
};
const clean: SourceRun = { ...site, notes: NONE };

type Written = { readonly path: string | undefined; readonly text: string | undefined; readonly files: FilesFake; readonly logger: LoggerFake };

const write = async (input: { readonly ran: ReadonlyArray<SourceRun>; readonly dryRun?: boolean }, failWrites = false): Promise<Written> => {
  const files = createFilesFake(failWrites ? { failWritesMatching: 'problems.jsonl' } : {});
  const logger = createLoggerFake();
  const path = await createWriteProblemFile({ files, logger, kbRoot: 'kb' })({ startedAt: STARTED, dryRun: input.dryRun ?? false, ran: input.ran });
  return { path, text: files.written.get(PROBLEMS), files, logger };
};

describe('the problem file of a run', () => {
  it('the rows of all sources go to _runs/<stamp>/problems.jsonl, and the writer answers with its path', async () => {
    const { path, text } = await write({ ran: [mailbox, site] });

    expect(path).toBe(PROBLEMS);
    expect(text?.split('\n').map((line) => (line === '' ? '' : (JSON.parse(line) as { source: string }).source))).toEqual(['Mailbox', 'Espace Contoso', '']);
  });

  it('a run with no problem writes no file', async () => {
    const { path, files } = await write({ ran: [clean] });

    expect(path).toBeUndefined();
    expect(files.written.size).toBe(0);
  });

  it('a dry run writes no file', async () => {
    const { path, files } = await write({ ran: [mailbox], dryRun: true });

    expect(path).toBeUndefined();
    expect(files.written.size).toBe(0);
  });

  it('a file that cannot be written is logged, and the run goes on with no path', async () => {
    const { path, logger } = await write({ ran: [mailbox] }, true);

    expect(path).toBeUndefined();
    expect(logger.calls).toContainEqual({ level: 'warn', event: 'problems.unwritten', meta: { cause: 'write-failed' } });
  });
});
