import { describe, expect, it } from 'bun:test';
import { judge, keepKey } from './prune-rule.ts';
import { teamUnits } from './prune-team.ts';
import { emptyTeamState, withPost } from './team-state.ts';
import type { PostRecord } from './team-state.ts';

const ROOT = 'kb/Teams/Northwind';
const GENERAL = '19:gen@thread.tacv2';

const record = (name: string, lastModified: string): PostRecord => ({ file: `${ROOT}/General/2026-09-01/${name}.md`, lastModified, title: name });

const unitsOf = (posts: Readonly<Record<string, PostRecord>>): ReturnType<typeof teamUnits> =>
  teamUnits(
    Object.entries(posts).reduce((state, [id, held]) => withPost(state, GENERAL, 'General', id, held), emptyTeamState('t1', 'Northwind')),
    { kbRoot: 'kb', source: 'Northwind', teamId: 't1' }
  );

describe('the units of a team', () => {
  it('a post older than the limit is a unit with its note, aged by its last activity, and a post with a newer one is young', () => {
    const [old, fresh] = unitsOf({ a: record('Post a', '2026-09-02T09:00:00Z'), b: record('Post b', '2026-12-01T09:00:00Z') });

    expect(old?.files).toStrictEqual([`${ROOT}/General/2026-09-01/Post a.md`]);
    expect(old?.row).toEqual({
      sourceKind: 'team',
      source: 'Northwind',
      key: 'a',
      kind: 'pruned',
      what: [],
      who: 'unknown',
      path: 'Teams/Northwind/General/2026-09-01/Post a.md',
      teamId: 't1',
      channelId: GENERAL,
    });
    expect(old && judge(old.facts, '2026-11-25', new Set())).toEqual({ kind: 'prune', age: '2026-09-02T09:00:00Z' });
    expect(fresh && judge(fresh.facts, '2026-11-25', new Set())).toEqual({ kind: 'young' });
  });

  it('a post with no time stays, with date not known', () => {
    const [unknown] = unitsOf({ a: record('Post a', '') });

    expect(unknown && judge(unknown.facts, '2026-11-25', new Set())).toEqual({ kind: 'keep', reason: 'date not known' });
  });

  it('the keep list keeps a post', () => {
    const [kept] = unitsOf({ a: record('Post a', '2026-09-02T09:00:00Z') });

    expect(kept && judge(kept.facts, '2026-11-25', new Set([keepKey('team', 'Northwind', 'a')]))).toEqual({ kind: 'keep', reason: 'in the keep list' });
  });
});
