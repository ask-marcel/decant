import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { pickerView } from '../composition/picker-view.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createOpenChangeLog } from './change-log.ts';
import { createWriteProblemFile } from './problem-file.ts';
import type { PruneView } from './ports/prune-view.ts';
import type { Prune } from './prune.ts';
import type { SourcePruned } from './prune-steps.ts';
import type { RunFailure } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';
import { createUpdateWhenStale } from './update-when-stale.ts';
import type { UpdateInput } from './update-when-stale.ts';

const CHANGES = 'kb/_runs/2026-12-02T07-00-00.000Z/changes.jsonl';
const SYNCED: Change = { sourceKind: 'mailbox', source: 'Mailbox', key: 'new-thread', kind: 'added', what: [], who: 'other' };
const PRUNED: Change = { sourceKind: 'mailbox', source: 'Mailbox', key: 'old-thread', kind: 'pruned', what: [], who: 'unknown' };
const MAILBOX: SourceRun = {
  id: 'mailbox',
  kind: 'mailbox',
  source: 'Mailbox',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
};
const REQUEST = { days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set<string>() };

const view: PruneView = { line: (line) => `line ${line.path}`, source: (pruned) => `source ${pruned.source}`, total: () => 'total' };

type Updated = {
  readonly outcome: Result<ReadonlyArray<SourceRun>, RunFailure>;
  readonly keys: ReadonlyArray<string>;
  readonly pruneCalls: number;
  readonly shown: ReadonlyArray<string>;
};

const update = async (
  input: UpdateInput,
  sync: Result<ReadonlyArray<SourceRun>, RunFailure>,
  done: Result<ReadonlyArray<SourcePruned>, { step: string; cause: string; message: string }> = ok([])
): Promise<Updated> => {
  const files = createFilesFake({ directories: { 'kb/_runs': [] } });
  const prompt = createPromptFake();
  let pruneCalls = 0;
  const prune: Prune = async (asked) => {
    pruneCalls += 1;
    await asked.recordChanges?.([PRUNED]);
    return done;
  };
  const outcome = await createUpdateWhenStale({
    runSync: async (given) => {
      await given.recordChanges?.([SYNCED]);
      return sync;
    },
    files,
    clock: createClockFake('2026-12-02T07:00:00.000Z'),
    logger: createLoggerFake(),
    prompt,
    view: pickerView,
    kbRoot: 'kb',
    prune,
    pruneView: view,
    openChangeLog: createOpenChangeLog({
      appendText: async (path, text) => files.writeText(path, (files.written.get(path) ?? '') + text),
      files,
      removeFolder: async () => ok(undefined),
      logger: createLoggerFake(),
      kbRoot: 'kb',
    }),
    writeProblems: createWriteProblemFile({ files, logger: createLoggerFake(), kbRoot: 'kb' }),
  })(input);
  const keys = (files.written.get(CHANGES) ?? '')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line).key);
  return { outcome, keys, pruneCalls, shown: prompt.shown };
};

const UPDATE: UpdateInput = { command: 'update', driveIds: [], maxBytes: 1, concurrency: 4, dryRun: false, prune: REQUEST };

describe('an update that prunes after its sync', () => {
  it('prunes after a sync that got to the end, and the rows of the prune come after the rows of the sync in the same change file', async () => {
    const { outcome, keys, shown } = await update(UPDATE, ok([MAILBOX]), ok([{ source: 'Mailbox', pruned: 1, kept: 0, bytes: 10, stuck: 0, lines: [] }]));

    expect(keys).toEqual(['new-thread', 'old-thread']);
    expect(outcome).toEqual(ok([MAILBOX]));
    expect(shown).toEqual(['source Mailbox', 'total', `changes: ${CHANGES}`]);
  });

  it('does not prune after a sync that stopped', async () => {
    const stopped: Result<never, RunFailure> = err({ step: 'auth', cause: 'auth', message: 'signed out', ran: [] });
    const { pruneCalls, keys } = await update(UPDATE, stopped);

    expect(pruneCalls).toBe(0);
    expect(keys).toEqual(['new-thread']);
  });

  it('does not prune when no number is given or kept', async () => {
    const { pruneCalls } = await update({ ...UPDATE, prune: undefined }, ok([MAILBOX]));

    expect(pruneCalls).toBe(0);
  });

  it('files the prune could not delete count as failed, and a prune that stops stops the run with the sources it got through', async () => {
    const stuck = await update(UPDATE, ok([MAILBOX]), ok([{ source: 'Mailbox', pruned: 1, kept: 0, bytes: 10, stuck: 2, lines: [] }]));
    const stopped = await update(UPDATE, ok([MAILBOX]), err({ step: 'savePruneState', cause: 'write-failed', message: 'disk full' }));

    expect(stuck.outcome.ok && stuck.outcome.value.map((run) => [run.id, run.summary.failed])).toEqual([
      ['mailbox', 0],
      ['prune', 2],
    ]);
    expect(stopped.outcome).toEqual(err({ step: 'savePruneState', cause: 'write-failed', message: 'disk full', ran: [MAILBOX] }));
  });
});
