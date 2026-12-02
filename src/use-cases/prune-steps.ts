import { dirname } from 'node:path/posix';
import type { PruneLine, SourcePruned } from '../domain/prune-summary.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { judge } from '../domain/prune-rule.ts';
import type { Verdict } from '../domain/prune-rule.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { dayIn } from '../domain/zoned-day.ts';
import type { PruneDisk } from './ports/prune-disk.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import type { WriteDown } from './put-aside.ts';
import { recordRows } from './record-rows.ts';

// One source as a prune sees it. `commit` saves its state without the units given, with the mark of
// this prune and the files owed; `owed` is what an earlier prune owed and did not delete; `holds` says
// whether a unit of the state holds a path now, absent for a folder that keeps no state; `extra` names
// the shared files the pruned units leave with no user, absent when the source shares none; `indexes` takes the lines of the pruned units out of the pages that list them.
export type SourcePrune = {
  readonly name: string;
  readonly root: string;
  readonly units: ReadonlyArray<PruneUnit>;
  readonly owed: ReadonlyArray<string>;
  readonly holds?: (path: string) => boolean;
  readonly extra?: (pruned: ReadonlyArray<PruneUnit>) => ReadonlyArray<string>;
  readonly commit: (pruned: ReadonlyArray<PruneUnit>, owed: ReadonlyArray<string>) => Promise<Result<void, StepError>>;
  readonly indexes: (pruned: ReadonlyArray<PruneUnit>) => Promise<void>;
};

export type { PruneLine, SourcePruned } from '../domain/prune-summary.ts';

export type PruneStepsDeps = { readonly disk: PruneDisk; readonly owesDelete: WriteDown; readonly timezone: string };

export type PruneRules = { readonly limit: string; readonly keepList: ReadonlySet<string>; readonly dryRun: boolean; readonly recordChanges?: RecordChanges };

const dayOf = (moment: string, zone: string): string => (moment.length === 10 ? moment : dayIn(moment, zone));

const lineOf = (unit: PruneUnit, verdict: Verdict, zone: string): PruneLine | undefined => {
  if (verdict.kind === 'keep') return { action: 'keep', path: unit.note, why: verdict.reason };
  if (verdict.kind === 'young') return undefined;
  return { action: 'prune', path: unit.note, why: `${unit.ageLabel} ${dayOf(verdict.age, zone)}` };
};

const sizeOfAll = async (disk: PruneDisk, paths: ReadonlyArray<string>): Promise<number> => {
  const sizes = await Promise.all(paths.map(async (path) => (await disk.sizeOf(path)) ?? 0));
  return sizes.reduce((total, size) => total + size, 0);
};

// Each file goes, then each folder that its delete left empty, up to the folder of the source. A file
// that will not delete is written down, and the next run tries again.
const deleteAll = async (deps: PruneStepsDeps, root: string, paths: ReadonlyArray<string>): Promise<number> => {
  const done = await Promise.all(paths.map(async (path) => ({ path, removed: await deps.disk.remove(path) })));
  const stuck = done.flatMap((one) => (one.removed.ok ? [] : [{ path: one.path, error: one.removed.error }]));
  for (const folder of new Set(paths.map((path) => dirname(path)))) await deps.disk.removeEmpty(folder, root);
  await deps.owesDelete(stuck);
  return stuck.length;
};

const summaryOf = (source: SourcePrune, judged: ReadonlyArray<{ readonly unit: PruneUnit; readonly verdict: Verdict }>, zone: string): Omit<SourcePruned, 'bytes' | 'stuck'> => ({
  source: source.name,
  pruned: judged.filter(({ verdict }) => verdict.kind === 'prune').length,
  kept: judged.filter(({ verdict }) => verdict.kind === 'keep').length,
  lines: judged.flatMap(({ unit, verdict }) => {
    const line = lineOf(unit, verdict, zone);
    return line === undefined ? [] : [line];
  }),
});

// For each source, in this order: the rows, the state without the units and with their files owed,
// the index lines, the deletes, then the state with nothing owed. A run killed before the first save
// deleted nothing and gives the rows again; one killed after it leaves the files owed in the state,
// and the next prune deletes them first. A path that a unit holds again is never deleted.
export const pruneSource = async (deps: PruneStepsDeps, rules: PruneRules, source: SourcePrune): Promise<Result<SourcePruned, StepError>> => {
  const judged = source.units.map((unit) => ({ unit, verdict: judge(unit.facts, rules.limit, rules.keepList) }));
  const pruned = judged.filter(({ verdict }) => verdict.kind === 'prune').map(({ unit }) => unit);
  const files = [...source.owed.filter((path) => source.holds?.(path) !== true), ...pruned.flatMap((unit) => unit.files), ...(source.extra?.(pruned) ?? [])];
  const summary = summaryOf(source, judged, deps.timezone);
  const bytes = await sizeOfAll(deps.disk, files);
  if (rules.dryRun || (files.length === 0 && source.owed.length === 0)) return ok({ ...summary, bytes, stuck: 0 });
  const recorded = await recordRows(
    rules.recordChanges,
    pruned.map((unit) => unit.row)
  );
  if (!recorded.ok) return recorded;
  const committed = await source.commit(pruned, files);
  if (!committed.ok) return committed;
  await source.indexes(pruned);
  const stuck = await deleteAll(deps, source.root, files);
  const settled = await source.commit([], []);
  return settled.ok ? ok({ ...summary, bytes, stuck }) : settled;
};
