import { describe, expect, it } from 'bun:test';
import { emptyNotebookState } from './notebook-state.ts';
import type { NotebookState, PageRecord } from './notebook-state.ts';
import { notebookUnits } from './prune-notebook.ts';
import { judge, keepKey } from './prune-rule.ts';

const ROOT = 'kb/OneNote/Field notes';

const page = (title: string, lastModified: string): PageRecord => ({ file: `${ROOT}/Visits/${title}.md`, lastModified, title, section: 's1' });

const state = (pages: NotebookState['pages'], retry?: NotebookState['retry']): NotebookState => ({
  ...emptyNotebookState({ id: 'n1', name: 'Field notes', webUrl: '', site: undefined }),
  pages,
  ...(retry === undefined ? {} : { retry }),
});

const units = (held: NotebookState): ReturnType<typeof notebookUnits> => notebookUnits(held, { kbRoot: 'kb', source: 'Field notes' });

describe('the units of a notebook', () => {
  it('an old page is a unit with its note, aged by its last edit, and a page with a newer edit is young', () => {
    const [old, fresh] = units(state({ p1: page('Site visit', '2026-09-01T09:00:00Z'), p2: page('Plan', '2026-12-01T09:00:00Z') }));

    expect(old?.files).toStrictEqual([`${ROOT}/Visits/Site visit.md`]);
    expect(old?.row).toEqual({
      sourceKind: 'notebook',
      source: 'Field notes',
      key: 'p1',
      kind: 'pruned',
      what: [],
      who: 'unknown',
      path: 'OneNote/Field notes/Visits/Site visit.md',
    });
    expect(old && judge(old.facts, '2026-11-25', new Set())).toEqual({ kind: 'prune', age: '2026-09-01T09:00:00Z' });
    expect(fresh && judge(fresh.facts, '2026-11-25', new Set())).toEqual({ kind: 'young' });
  });

  it('a page owed another try stays with state not known', () => {
    const [owed] = units(
      state({ p1: page('Site visit', '2026-09-01T09:00:00Z') }, { p1: { attempts: 1, version: '2026-09-01T09:00:00Z', name: 'Site visit', reason: 'timeout' } })
    );

    expect(owed && judge(owed.facts, '2026-11-25', new Set())).toEqual({ kind: 'keep', reason: 'state not known' });
  });
});

describe('the pages of a notebook that stay', () => {
  it('a page with no time stays with date not known, and the keep list keeps a page', () => {
    const [undated, kept] = units(state({ p1: page('Site visit', ''), p2: page('Plan', '2026-09-01T09:00:00Z') }));

    expect(undated && judge(undated.facts, '2026-11-25', new Set())).toEqual({ kind: 'keep', reason: 'date not known' });
    expect(kept && judge(kept.facts, '2026-11-25', new Set([keepKey('notebook', 'Field notes', 'p2')]))).toEqual({ kind: 'keep', reason: 'in the keep list' });
  });
});
