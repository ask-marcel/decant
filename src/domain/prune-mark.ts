import { isBefore } from './sync-window.ts';
import { compareText } from './utilities/compare-text.ts';

// What a source state keeps of its prunes. `prunedBefore` is the limit day of the last prune: a read
// of the whole source skips each unit that the state does not hold and that a prune would delete now
// against that day, so a pruned unit comes back only with a cause. `pruneOwed` is the files of the units
// the last prune took out of the state and did not delete yet: a prune killed after its state save
// leaves them, and the next prune deletes them. Both are absent from a state that was never pruned.
// `ages` keeps, for each item, what its age is read from: the end of an event, the end of a series
// (`none` for a rule with no end, `numbered` for a count of occurrences), the day a task was completed,
// and whether a task repeats. Kept beside the records, by the id of the item, so a record keeps its shape.
export type ItemAge = { readonly end?: string; readonly seriesEnd?: string; readonly completed?: string; readonly repeats?: true };

export type PruneMark = { readonly prunedBefore?: string; readonly pruneOwed?: ReadonlyArray<string>; readonly ages?: Readonly<Record<string, ItemAge>> };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const pruneMarkOf = (raw: unknown): PruneMark => {
  if (!isRecord(raw)) return {};
  const before = raw['prunedBefore'];
  const owed = raw['pruneOwed'];
  const ages = raw['ages'];
  return {
    ...(typeof before === 'string' ? { prunedBefore: before } : {}),
    ...(Array.isArray(owed) ? { pruneOwed: owed.filter((path): path is string => typeof path === 'string') } : {}),
    ...(isRecord(ages) ? { ages: Object.fromEntries(Object.entries(ages).flatMap(([id, age]) => (isRecord(age) ? [[id, ageOf(age)] as const] : []))) } : {}),
  };
};

const textOf = (raw: Record<string, unknown>, key: string): { readonly [key: string]: string } => (typeof raw[key] === 'string' ? { [key]: raw[key] } : {});

const ageOf = (raw: Record<string, unknown>): ItemAge => ({
  ...textOf(raw, 'end'),
  ...textOf(raw, 'seriesEnd'),
  ...textOf(raw, 'completed'),
  ...(raw['repeats'] === true ? { repeats: true } : {}),
});

// The age of one item kept, in the order of the ids, so the state reads the same whatever order the
// items were written in.
export const withAge = <S extends PruneMark>(state: S, id: string, age: ItemAge): S => ({
  ...state,
  ages: Object.fromEntries(Object.entries({ ...state.ages, [id]: age }).toSorted(([left], [right]) => compareText(left, right))),
});

export const withoutAge = <S extends PruneMark>(state: S, id: string): S =>
  state.ages?.[id] === undefined ? state : { ...state, ages: Object.fromEntries(Object.entries(state.ages).filter(([held]) => held !== id)) };

// A state after a prune: its mark moves to the limit day of this prune, never back, and it owes these
// files. No file owed leaves no list.
export const withPruneMark = <S extends PruneMark>(state: S, limit: string, owed: ReadonlyArray<string>): S => {
  const kept = state.prunedBefore !== undefined && limit < state.prunedBefore ? state.prunedBefore : limit;
  return { ...state, prunedBefore: kept, pruneOwed: owed.length === 0 ? undefined : owed };
};

// A unit the state does not hold, read whole again, that a prune would delete now: not live, and its
// age moment before the mark.
export const prunedAway = (mark: string | undefined, age: string | undefined, live: boolean): boolean => mark !== undefined && !live && age !== undefined && isBefore(age, mark);

// A run that reaches further back than the cursors of the source, by a day given by hand, gets the old
// units again: the mark goes.
export const withoutPruneMark = <S extends PruneMark>(state: S): S => {
  return { ...state, prunedBefore: undefined };
};
