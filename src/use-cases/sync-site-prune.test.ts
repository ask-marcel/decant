import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { ok } from '../domain/result.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import type { DriveState, SiteState } from '../domain/site-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncSite } from './sync-site.ts';

const SITE = { id: 's1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' };
const STATE_PATH = 'kb/SharePoint sites/Northwind/.sync-state.json';

const item = (lastModified: string): DriveItem => ({ id: 'a', name: 'Budget.txt', kind: 'file', size: 10, path: 'Budget.txt', lastModified, cTag: 'c1', webUrl: '' });

// A site after a prune on 2 December with 7 days left: the one old file of its library is gone.
const pruned = (drive: Partial<DriveState> = {}): SiteState => ({
  ...emptySiteState(SITE),
  drives: { d1: { name: 'Documents', pending: [], items: {}, retry: {}, folders: {}, ...drive } },
  prunedBefore: '2026-11-25',
});

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: SiteState };

const sync = async (state: SiteState, lastModified: string, since?: string): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeSiteState(state) } });
  const reader = createDriveReaderFake({ pages: [{ items: [item(lastModified)], skipped: 0, deltaLink: 'cursor-2' }] });
  const clock = createClockFake('2026-12-03T09:00:00Z');
  const rows: Change[] = [];
  const convertFile = createConvertFile({ reader, files, clock, logger: createLoggerFake(), progress: createProgressFake() });
  await createSyncSite({ reader, files, convertFile, clock, logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb', timezone: 'UTC' })({
    site: SITE,
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 1024,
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

describe('a library read whole again after a prune', () => {
  it('does not bring back a pruned file with no new change', async () => {
    const synced = await sync(pruned(), '2026-09-01T09:00:00Z');

    expect(synced.rows).toStrictEqual([]);
    expect(synced.state.drives['d1']?.items).toStrictEqual({});
    expect(synced.state.prunedBefore).toBe('2026-11-25');
  });

  it('a pruned file with a new change comes back, as added', async () => {
    const synced = await sync(pruned(), '2026-12-02T09:00:00Z');

    expect(synced.rows.map((row) => [row.sourceKind, row.key, row.kind])).toEqual([['site', 'a', 'added']]);
  });

  it('a day given by hand before the day of the cursor brings the old file back, and the mark goes', async () => {
    const synced = await sync(pruned({ deltaLink: 'cursor-1', since: '2026-11-25' }), '2026-09-01T09:00:00Z', '2026-08-01');

    expect(synced.rows.map((row) => [row.key, row.kind])).toEqual([['a', 'added']]);
    expect(synced.state.prunedBefore).toBeUndefined();
  });
});
