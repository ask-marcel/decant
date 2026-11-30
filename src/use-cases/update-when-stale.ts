import { DEFAULT_KEEP_RUNS_DAYS } from '../domain/change-row.ts';
import { parseLastUpdate, serializeLastUpdate } from '../domain/last-update.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { PickerView } from './ports/picker-view.ts';
import type { Prompt } from './ports/prompt.ts';
import type { RunSync, RunSyncInput } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';
import type { OpenChangeLog } from './change-log.ts';

export const LAST_UPDATE_FILE = '.last-update.json';

export type UpdateInput = RunSyncInput & {
  readonly maxAgeMinutes?: number;
  // How many days of `_runs/` folders to keep. Absent, the default.
  readonly keepRunsDays?: number;
};

export type UpdateWhenStale = (input: UpdateInput) => ReturnType<RunSync>;

export type UpdateWhenStaleDeps = {
  readonly runSync: RunSync;
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly prompt: Prompt;
  readonly view: Pick<PickerView, 'stillFresh' | 'changeFile'>;
  readonly kbRoot: string;
  // The file naming each item the run changed, under the start time of the run, written as it goes.
  readonly openChangeLog: OpenChangeLog;
};

const MINUTE = 60_000;

const recordPath = (deps: UpdateWhenStaleDeps): string => `${deps.kbRoot}/${LAST_UPDATE_FILE}`;

// The start of the last full update, or none when there is no record.
const lastFullUpdate = async (deps: UpdateWhenStaleDeps): Promise<string | undefined> => {
  const text = await deps.files.readText(recordPath(deps));
  return text.ok ? parseLastUpdate(text.value) : undefined;
};

// Whole minutes since the last update started, or no end of them when there is no record or its time
// is ahead of the clock: a clock set back must not turn every update after it off.
const minutesSinceLast = async (deps: UpdateWhenStaleDeps, now: string): Promise<number> => {
  const at = await lastFullUpdate(deps);
  const elapsed = at === undefined ? -1 : Date.parse(now) - Date.parse(at);
  return elapsed < 0 ? Number.POSITIVE_INFINITY : Math.floor(elapsed / MINUTE);
};

// How long ago the last update started, when that is less than the max age. None without a max age.
const freshness = async (deps: UpdateWhenStaleDeps, now: string, maxAge: number | undefined): Promise<{ readonly ago: number; readonly maxAge: number } | undefined> => {
  if (maxAge === undefined) return undefined;
  const ago = await minutesSinceLast(deps, now);
  return ago < maxAge ? { ago, maxAge } : undefined;
};

// The record after a run that finished: an update is a full update and the last run, a named run or
// a sync from the picker is the last run only, and keeps the time of the last full update.
const recordAfter = async (deps: UpdateWhenStaleDeps, input: UpdateInput, at: string): Promise<string> =>
  input.command === 'update' ? serializeLastUpdate(at, at) : serializeLastUpdate(await lastFullUpdate(deps), at);

// Kept for every run that finished, failed items included: a source that fails on every run would
// otherwise turn the skip off for good. A run that stopped, a dry run and a sync that ran no source
// keep nothing.
const keep = async (deps: UpdateWhenStaleDeps, input: UpdateInput, at: string, ran: ReadonlyArray<SourceRun>): Promise<void> => {
  if (input.dryRun || (input.command !== 'update' && ran.length === 0)) return;
  const written = await deps.files.writeText(recordPath(deps), await recordAfter(deps, input, at));
  if (!written.ok) deps.logger.warn('lastUpdate.unkept', { cause: written.error.kind });
};

// An agent can ask for an update before each question it answers: with a max age, an update that
// follows one a short time ago does nothing, asks Graph nothing, and leaves the last report in place.
// Each source records its rows in the change file before it saves its state, so a run that stopped,
// or was killed, leaves on disk the rows of what it wrote. Only a run that got to the end moves
// `last_run`.
export const createUpdateWhenStale =
  (deps: UpdateWhenStaleDeps): UpdateWhenStale =>
  async (input) => {
    const now = deps.clock.nowIso();
    const fresh = await freshness(deps, now, input.maxAgeMinutes);
    if (fresh !== undefined) {
      deps.prompt.show(deps.view.stillFresh(fresh.ago, fresh.maxAge));
      return { ok: true, value: [] };
    }
    const log = deps.openChangeLog({ startedAt: now, dryRun: input.dryRun });
    const outcome = await deps.runSync({ ...input, recordChanges: log.record });
    const changes = await log.close(input.keepRunsDays ?? DEFAULT_KEEP_RUNS_DAYS);
    if (outcome.ok) await keep(deps, input, now, outcome.value);
    if (changes !== undefined) deps.prompt.show(deps.view.changeFile(changes));
    return outcome;
  };
