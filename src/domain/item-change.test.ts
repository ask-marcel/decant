import { describe, expect, it } from 'bun:test';
import type { ItemOf } from './item-change.ts';
import { parseMarks, writtenChange } from './item-change.ts';

const ITEM: ItemOf = { sourceKind: 'plan', source: 'Launch', key: 'task-1', kbRoot: 'kb' };

describe('the change row of an item that a run wrote', () => {
  it('a state file with no marks for an item gives no marks', () => {
    expect(parseMarks(null)).toBeUndefined();
  });

  it('a mark that is not text is not a mark', () => {
    expect(parseMarks({ status: '50', due: 3 })).toStrictEqual({ status: '50' });
  });

  it('a record from before the marks whose source has a new version gives an updated row with content', () => {
    const row = writtenChange({ item: ITEM, before: { file: 'kb/Plan/a.md', version: 'v1' }, after: { file: 'kb/Plan/a.md', version: 'v2', marks: { status: '50' } } });

    expect(row?.kind).toBe('updated');
    expect(row?.what).toStrictEqual(['content']);
  });

  it('a source that gives no time of change gives a row with no when', () => {
    const row = writtenChange({ item: ITEM, before: undefined, after: { file: 'kb/Plan/a.md', version: 'v1', marks: {} } });

    expect(row).toStrictEqual({ sourceKind: 'plan', source: 'Launch', key: 'task-1', who: 'unknown', path: 'Plan/a.md', kind: 'added', what: [] });
  });

  it('an item that moved to a different bucket and also changed its status is updated, not moved', () => {
    const row = writtenChange({
      item: ITEM,
      before: { file: 'kb/Plan/a.md', version: 'v1', marks: { bucket: 'bucket-1', status: '0' } },
      after: { file: 'kb/Plan/a.md', version: 'v2', marks: { bucket: 'bucket-2', status: '50' } },
    });

    expect(row?.kind).toBe('updated');
    expect(row?.what).toStrictEqual(['bucket', 'status']);
  });
});
