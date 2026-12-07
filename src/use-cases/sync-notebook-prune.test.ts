import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyNotebookState, serializeNotebookState } from '../domain/notebook-state.ts';
import type { NotebookState } from '../domain/notebook-state.ts';
import type { Notebook, NotebookPage, NotebookSection } from '../domain/onenote.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncNotebook } from './sync-notebook.ts';

const NOTEBOOK: Notebook = { id: 'n1', name: 'Field notes', webUrl: '', site: undefined };
const STATE_PATH = 'kb/OneNote/Field notes/.sync-state.json';
const VISITS: NotebookSection = { id: 's1', name: 'Visits', group: '' };

const page = (lastModified: string): NotebookPage => ({ id: 'p1', title: 'Site visit', created: '2026-08-01T09:00:00Z', lastModified, webUrl: '' });

// A notebook after a prune on 2 December with 7 days left: its one old page is gone. The notebook is
// listed whole at each run, so the old page is listed again.
const pruned: NotebookState = { ...emptyNotebookState(NOTEBOOK), prunedBefore: '2026-11-25' };

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: NotebookState };

const sync = async (pages: ReadonlyArray<NotebookPage>): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeNotebookState(pruned) } });
  const rows: Change[] = [];
  await createSyncNotebook({
    reader: createNotebookReaderFake({ sections: { n1: [VISITS] }, pages: { s1: pages } }),
    files,
    clock: createClockFake('2026-12-03T09:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({
    notebook: NOTEBOOK,
    dryRun: false,
    concurrency: 1,
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

describe('a notebook listed again after a prune', () => {
  it('does not bring back a pruned page with no new edit', async () => {
    const synced = await sync([page('2026-09-01T09:00:00Z')]);

    expect(synced.rows).toStrictEqual([]);
    expect(synced.state.pages).toStrictEqual({});
    expect(synced.state.prunedBefore).toBe('2026-11-25');
  });

  it('a pruned page with a new edit comes back, as added', async () => {
    const synced = await sync([page('2026-12-02T09:00:00Z')]);

    expect(synced.rows.map((row) => [row.sourceKind, row.key, row.kind])).toEqual([['notebook', 'p1', 'added']]);
  });
});
