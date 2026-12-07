import { describe, expect, it } from 'bun:test';
import type { DriveItem } from './drive-item.ts';
import { libraryUnits, linksOf } from './prune-library.ts';
import { judge, keepKey } from './prune-rule.ts';
import { emptySiteState } from './site-state.ts';
import type { DriveState, SiteState } from './site-state.ts';
import type { ManifestEntry } from './worklist.ts';

const ROOT = 'kb/SharePoint sites/Northwind/Documents';

const entry = (name: string, modified?: string): ManifestEntry => ({
  path: `Plans/${name}`,
  cTag: 'c1',
  outputs: [`${ROOT}/Plans/${name}`, `${ROOT}/Plans/${name}.md`],
  ...(modified === undefined ? {} : { modified }),
});

const item = (id: string): DriveItem => ({ id, name: `${id}.docx`, kind: 'file', size: 1, path: `Plans/${id}.docx`, lastModified: '2026-09-01T09:00:00Z', cTag: 'c1', webUrl: '' });

const drive = (items: DriveState['items'], more: Partial<DriveState> = {}): DriveState => ({ name: 'Documents', pending: [], items, retry: {}, folders: { f1: 'Plans' }, ...more });

const state = (held: DriveState): SiteState => ({
  ...emptySiteState({ id: 's1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' }),
  drives: { d1: held },
});

const verdicts = (held: SiteState, links: ReadonlyMap<string, string> = new Map()): ReadonlyArray<unknown> =>
  libraryUnits(held, { kbRoot: 'kb', source: 'Northwind' }, links).map((unit) => judge(unit.facts, '2026-11-25', new Set()));

describe('the units of a library', () => {
  it('an old file is a unit with its outputs, a newer one is young, and a folder is no unit', () => {
    const units = libraryUnits(
      state(drive({ a: entry('Budget.xlsx', '2026-09-01T09:00:00Z'), b: entry('Plan.docx', '2026-12-01T09:00:00Z') })),
      { kbRoot: 'kb', source: 'Northwind' },
      new Map()
    );

    expect(units.map((unit) => unit.files)).toStrictEqual([
      [`${ROOT}/Plans/Budget.xlsx`, `${ROOT}/Plans/Budget.xlsx.md`],
      [`${ROOT}/Plans/Plan.docx`, `${ROOT}/Plans/Plan.docx.md`],
    ]);
    expect(units[0]?.row).toEqual({
      sourceKind: 'site',
      source: 'Northwind',
      key: 'a',
      kind: 'pruned',
      what: [],
      who: 'unknown',
      path: 'SharePoint sites/Northwind/Documents/Plans/Budget.xlsx.md',
    });
    expect(units.map((unit) => judge(unit.facts, '2026-11-25', new Set()))).toEqual([{ kind: 'prune', age: '2026-09-01T09:00:00Z' }, { kind: 'young' }]);
  });

  it('a file queued, a file owed another try and a file with no time stay', () => {
    const queued = drive({ a: entry('Budget.xlsx', '2026-09-01T09:00:00Z') }, { pending: [{ kind: 'convert', item: item('a') }] });
    const owed = drive({ a: entry('Budget.xlsx', '2026-09-01T09:00:00Z') }, { retry: { a: { item: item('a'), attempts: 1, reason: 'timeout' } } });

    expect([...verdicts(state(queued)), ...verdicts(state(owed)), ...verdicts(state(drive({ a: entry('Budget.xlsx') })))]).toEqual([
      { kind: 'keep', reason: 'state not known' },
      { kind: 'keep', reason: 'state not known' },
      { kind: 'keep', reason: 'date not known' },
    ]);
  });

  it('a file a unit that stays links to is live, and a file linked only from a unit this run deletes goes', () => {
    const held = state(drive({ a: entry('Budget.xlsx', '2026-09-01T09:00:00Z'), b: entry('Plan.docx', '2026-09-01T09:00:00Z') }));
    const links = linksOf(
      [
        { note: 'Mailbox/2026-12-01 Budget/note.md', links: { 'd1:a': 'Budget.xlsx' } },
        { note: 'Mailbox/2026-09-01 Plan/note.md', links: { 'd1:b': 'Plan.docx' } },
      ],
      new Set(['Mailbox/2026-09-01 Plan/note.md'])
    );

    expect(verdicts(held, links)).toEqual([
      { kind: 'keep', reason: 'linked from Mailbox/2026-12-01 Budget/note.md' },
      { kind: 'prune', age: '2026-09-01T09:00:00Z' },
    ]);
  });
});

describe('the files of a library that stay', () => {
  it('the keep list keeps a file, and a file with no note is no unit', () => {
    const held = state(drive({ a: entry('Budget.xlsx', '2026-09-01T09:00:00Z'), e: { path: 'Empty.bin', cTag: 'c1', outputs: [], modified: '2026-09-01T09:00:00Z' } }));
    const units = libraryUnits(held, { kbRoot: 'kb', source: 'Northwind' }, new Map());

    expect(units.map((unit) => unit.row.key)).toStrictEqual(['a']);
    expect(units[0] && judge(units[0].facts, '2026-11-25', new Set([keepKey('site', 'Northwind', 'a')]))).toEqual({ kind: 'keep', reason: 'in the keep list' });
  });
});
