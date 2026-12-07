import type { Change } from './change-row.ts';
import { relativeTo } from './index-page.ts';
import type { NotebookState, PageRecord } from './notebook-state.ts';
import type { PruneUnit } from './prune-mail.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';

// Where a notebook is: the knowledge base, and the name its rows go by.
export type NotebookPlace = { readonly kbRoot: string; readonly source: string };

// A page is never live: no state keeps a link to it, so it is aged by its last edit. A page owed
// another try is not settled, so it stays.
const factsOf = (state: NotebookState, place: NotebookPlace, pageId: string, record: PageRecord): UnitFacts => {
  const key = keepKey('notebook', place.source, pageId);
  if (state.retry?.[pageId] !== undefined) return { key, unknown: 'state not known' };
  return record.lastModified.length > 0 ? { key, age: record.lastModified } : { key };
};

// The row of a pruned page, keyed as the rows of the sync are: by the id of the page.
const rowOf = (place: NotebookPlace, pageId: string, note: string): Change => ({
  sourceKind: 'notebook',
  source: place.source,
  key: pageId,
  kind: 'pruned',
  what: [],
  who: 'unknown',
  path: note,
});

// Every page of the notebook as a unit: the sync writes no file beside the note of a page.
export const notebookUnits = (state: NotebookState, place: NotebookPlace): ReadonlyArray<PruneUnit> =>
  Object.entries(state.pages).map(([pageId, record]) => {
    const note = relativeTo(place.kbRoot, record.file);
    return { facts: factsOf(state, place, pageId, record), note, files: [record.file], row: rowOf(place, pageId, note), ageLabel: 'last edit' };
  });

// The state without the pruned pages, found by their notes.
export const withoutPages = (state: NotebookState, pruned: ReadonlyArray<PruneUnit>): NotebookState => {
  const gone = new Set(pruned.flatMap((unit) => unit.files));
  return { ...state, pages: Object.fromEntries(Object.entries(state.pages).filter(([, record]) => !gone.has(record.file))) };
};
