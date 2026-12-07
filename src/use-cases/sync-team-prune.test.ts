import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import { ok } from '../domain/result.ts';
import { emptyTeamState, serializeTeamState, withChannelCursor } from '../domain/team-state.ts';
import type { TeamState } from '../domain/team-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createSyncTeam } from './sync-team.ts';

const TEAM = { id: 't1', name: 'Northwind' };
const GENERAL = { id: '19:gen@thread.tacv2', name: 'General' };
const STATE_PATH = 'kb/Teams/Northwind/.sync-state.json';

const post = (lastModified: string): ChannelPost => ({
  ...{ id: 'a', subject: 'Post a', author: 'Jane Doe', created: '2026-09-01T09:00:00Z', lastModified, deleted: false, webUrl: '', preview: '' },
  messages: [{ id: 'a', modified: lastModified, edited: '', deleted: false, writerId: 'jane', mine: false }],
});

// A team after a prune on 2 December with 7 days left: its one old post is gone. The delta gives the old
// post again, as a read of the channel from the start does.
const pruned = (since?: string): TeamState => ({
  ...withChannelCursor(emptyTeamState(TEAM.id, TEAM.name), GENERAL.id, GENERAL.name, 'cursor-1', since),
  prunedBefore: '2026-11-25',
});

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: TeamState };

const sync = async (posts: ReadonlyArray<ChannelPost>, state: TeamState, since?: string): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeTeamState(state) } });
  const rows: Change[] = [];
  const syncTeam = createSyncTeam({
    reader: createTeamReaderFake({ posts: { [GENERAL.id]: posts }, deltaLinks: { [GENERAL.id]: 'cursor-2' } }),
    files,
    clock: createClockFake('2026-12-03T09:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  });
  await syncTeam({
    team: TEAM,
    channels: [GENERAL],
    concurrency: 1,
    dryRun: false,
    ...(since === undefined ? {} : { since }),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

describe('a channel read again after a prune', () => {
  it('does not bring back a pruned post with no new activity', async () => {
    const synced = await sync([post('2026-09-02T09:00:00Z')], pruned());

    expect(synced.rows).toStrictEqual([]);
    expect(synced.state.channels[GENERAL.id]?.posts).toStrictEqual({});
    expect(synced.state.prunedBefore).toBe('2026-11-25');
  });

  it('a pruned post with a new reply comes back, as added', async () => {
    const synced = await sync([post('2026-12-02T09:00:00Z')], pruned());

    expect(synced.rows.map((row) => [row.sourceKind, row.key, row.kind])).toEqual([['team', 'a', 'added']]);
  });

  it('a day given by hand before the day of the cursor brings the old post back, and the mark goes', async () => {
    const synced = await sync([post('2026-09-02T09:00:00Z')], pruned('2026-11-25'), '2026-08-01');

    expect(synced.rows.map((row) => [row.key, row.kind])).toEqual([['a', 'added']]);
    expect(synced.state.prunedBefore).toBeUndefined();
  });
});
