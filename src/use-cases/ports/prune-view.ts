import type { PruneLine, SourcePruned } from '../prune-steps.ts';

// The words a prune shows: one line for each unit of a dry run, one summary line for each source, and
// one total line.
export type PruneView = {
  readonly line: (line: PruneLine) => string;
  readonly source: (pruned: SourcePruned, dryRun: boolean) => string;
  readonly total: (pruned: ReadonlyArray<SourcePruned>, dryRun: boolean) => string;
};
