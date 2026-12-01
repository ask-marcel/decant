import type { Change, ChangeWhat } from './change-row.ts';
import { contentHash, shortHash } from './content-hash.ts';
import { relativeTo } from './index-page.ts';
import type { SourceKind } from './sync-state.ts';

// The values of one item that a change row compares, each under the `what` it stands for: a status,
// a due day, a hash of the rest of the note. A record from before the rows has none.
export type Marks = Readonly<Partial<Record<ChangeWhat, string>>>;

// A short hash of the values a note shows that no other mark holds, so a change to any of them is
// `content`.
export const contentMark = (shown: unknown): string => shortHash(contentHash(new TextEncoder().encode(JSON.stringify(shown))));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// The marks a state file holds for an item, absent when it holds none.
export const parseMarks = (raw: unknown): Marks | undefined =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined;

// An item as one run wrote it: its note, the version of the source it came from, and its marks.
export type Written = { readonly file: string; readonly version: string; readonly marks?: Marks };

// Which item, of which source, in which knowledge base.
export type ItemOf = { readonly sourceKind: SourceKind; readonly source: string; readonly key: string; readonly kbRoot: string };

// A change of these alone moves the item and changes nothing in it.
const PLACES: ReadonlySet<ChangeWhat> = new Set(['bucket']);

const changedMarks = (before: Marks, after: Marks): ReadonlyArray<ChangeWhat> =>
  Object.entries(after).flatMap(([what, value]) => (before[what as ChangeWhat] === value ? [] : [what as ChangeWhat]));

// A record from before the marks cannot say what changed: a new version is `content`, and the same
// version is a note written again for its ids alone, which is no change at the source.
const whatChanged = (before: Written, after: Written): ReadonlyArray<ChangeWhat> => {
  if (before.marks === undefined) return before.version === after.version ? [] : ['content'];
  return changedMarks(before.marks, after.marks ?? {});
};

const commonOf = (item: ItemOf, file: string, archived: string | undefined): Pick<Change, 'sourceKind' | 'source' | 'key' | 'who' | 'path' | 'archivePath'> => ({
  sourceKind: item.sourceKind,
  source: item.source,
  key: item.key,
  // None of these sources says who made a change.
  who: 'unknown',
  path: relativeTo(item.kbRoot, file),
  ...(archived === undefined ? {} : { archivePath: relativeTo(item.kbRoot, archived) }),
});

export type WrittenChange = {
  readonly item: ItemOf;
  readonly before: Written | undefined;
  readonly after: Written;
  // The time of the change in Microsoft 365, when the source gives one.
  readonly when?: string;
  // Where the earlier note went under the archive, when it went there.
  readonly archived?: string;
};

// The row of an item a run wrote, or none when nothing a reader sees changed: a note written again
// for its links, its ids, or a value the note does not show.
export const writtenChange = (input: WrittenChange): Change | undefined => {
  const { item, before, after } = input;
  const common = { ...commonOf(item, after.file, input.archived), ...(input.when === undefined ? {} : { when: input.when }) };
  if (before === undefined) return { ...common, kind: 'added', what: [] };
  const what = whatChanged(before, after);
  const moved = before.file !== after.file;
  if (what.length === 0 && !moved) return undefined;
  return {
    ...common,
    kind: what.every((one) => PLACES.has(one)) ? 'moved' : 'updated',
    what,
    ...(moved ? { previousPath: relativeTo(item.kbRoot, before.file) } : {}),
  };
};

// The row of an item gone from its source: the note it had, and where that note went.
export const removedChange = (item: ItemOf, file: string, archived: string | undefined): Change => ({ ...commonOf(item, file, archived), kind: 'removed', what: [] });
