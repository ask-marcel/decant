// One line of a dry run: a unit to prune and why it is old, or an old unit that stays and why.
export type PruneLine = { readonly action: 'prune' | 'keep'; readonly path: string; readonly why: string };

// What a prune did to one source: units deleted, old units kept by a rule, the bytes of the files
// deleted, the files that would not delete (written down for the next run), and the lines of a dry run.
export type SourcePruned = {
  readonly source: string;
  readonly pruned: number;
  readonly kept: number;
  readonly bytes: number;
  readonly stuck: number;
  readonly lines: ReadonlyArray<PruneLine>;
};
