import { describe, expect, it } from 'bun:test';
import type { PruneMark } from './prune-mark.ts';
import { prunedAway, pruneMarkOf, withAge, withoutAge, withoutPruneMark, withPruneMark } from './prune-mark.ts';

describe('the prune mark of a state', () => {
  it('reads the day of the last prune, the files owed and the ages, and drops what is not one of them', () => {
    const raw = {
      prunedBefore: '2026-11-25',
      pruneOwed: ['kb/a.md', 3],
      ages: { a: { end: '2026-01-05T10:00:00Z', seriesEnd: 'none', completed: 5, repeats: true }, b: 'nope', c: { repeats: 'yes' } },
    };

    expect(pruneMarkOf(raw)).toEqual({ prunedBefore: '2026-11-25', pruneOwed: ['kb/a.md'], ages: { a: { end: '2026-01-05T10:00:00Z', seriesEnd: 'none', repeats: true }, c: {} } });
    expect(pruneMarkOf({ prunedBefore: 5, pruneOwed: 'kb/a.md', ages: [] })).toStrictEqual({ ages: {} });
    expect(pruneMarkOf(null)).toStrictEqual({});
    expect(pruneMarkOf('state')).toStrictEqual({});
  });

  it('keeps the ages in the order of the ids, and takes one out', () => {
    const start: PruneMark = { ages: { m: { completed: '2026-10-01' } } };
    const state = withAge(withAge(start, 'z', {}), 'a', { repeats: true });

    expect(Object.keys(state.ages ?? {})).toStrictEqual(['a', 'm', 'z']);
    expect(withoutAge(state, 'm').ages).toStrictEqual({ a: { repeats: true }, z: {} });
    expect(withoutAge(state, 'absent')).toBe(state);
  });

  it('moves the mark to the limit of this prune, never back, and keeps the files owed only when there are some', () => {
    expect(withPruneMark({}, '2026-11-25', ['kb/a.md'])).toEqual({ prunedBefore: '2026-11-25', pruneOwed: ['kb/a.md'] });
    expect(withPruneMark({ prunedBefore: '2026-11-25', pruneOwed: ['kb/a.md'] }, '2026-11-26', []).prunedBefore).toBe('2026-11-26');
    expect(withPruneMark({ prunedBefore: '2026-11-25' }, '2026-11-20', []).prunedBefore).toBe('2026-11-25');
    expect(withPruneMark({ prunedBefore: '2026-11-25', pruneOwed: ['kb/a.md'] }, '2026-11-25', []).pruneOwed).toBeUndefined();
    expect(withoutPruneMark({ prunedBefore: '2026-11-25' }).prunedBefore).toBeUndefined();
  });

  it('a unit read again is pruned away only with a mark, an age before it, and nothing that keeps it live', () => {
    expect(prunedAway('2026-11-25', '2026-10-01T09:00:00Z', false)).toBe(true);
    expect(prunedAway(undefined, '2026-10-01T09:00:00Z', false)).toBe(false);
    expect(prunedAway('2026-11-25', undefined, false)).toBe(false);
    expect(prunedAway('2026-11-25', '2026-10-01T09:00:00Z', true)).toBe(false);
    expect(prunedAway('2026-11-25', '2026-11-25T00:00:00Z', false)).toBe(false);
  });
});
