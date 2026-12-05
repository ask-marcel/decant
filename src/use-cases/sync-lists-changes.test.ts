import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyListsState, serializeListsState, withList } from '../domain/lists-state.ts';
import type { ListRecord, ListsState } from '../domain/lists-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { listFingerprint } from '../domain/sharepoint-list.ts';
import type { ListItem, SharePointList } from '../domain/sharepoint-list.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncLists } from './sync-lists.ts';
import type { SourceRun } from './sync-site.ts';

const SITE = { id: 'site-1', name: 'Espace Contoso' };
const ROOT = 'kb/SharePoint lists/Espace Contoso';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const NOTE = 'SharePoint lists/Espace Contoso/Projects.md';
const WHEN = '2026-09-11T10:00:00Z';
const OLD_NOTE = '---\nlist: Projects\n---\n\n# Projects\n';

const list = (name = 'Projects'): SharePointList => ({
  id: 'projects',
  name,
  description: '',
  webUrl: `https://tenant.sharepoint.com/Lists/${name}`,
  template: 'genericList',
  hidden: false,
});
const COLUMNS = [{ name: 'Title', label: 'Title', hidden: false, readOnly: false }];
const ROWS: ReadonlyArray<ListItem> = [
  { id: '1', lastModified: '2026-09-10T10:00:00Z', webUrl: '', fields: { Title: 'Falcon' } },
  { id: '2', lastModified: WHEN, webUrl: '', fields: { Title: 'Eagle' } },
];
const SAME = listFingerprint(['Title'], ROWS);

const RECORDED: ListRecord = { file: `kb/${NOTE}`, fingerprint: 'older rows', name: 'Projects' };

// The lists as the run before left them: one list, its table on disk.
const known = (record: ListRecord = RECORDED, change: (state: ListsState) => ListsState = (state) => state): Readonly<Record<string, string>> => ({
  [STATE_PATH]: serializeListsState(change(withList(emptyListsState(SITE.id, SITE.name), 'projects', record))),
  [record.file]: OLD_NOTE,
});

type Recorder = { readonly rows: Change[]; readonly stateAtRecord: Array<string | undefined>; readonly record: RecordChanges };

const recorder = (files: FilesFake, refused?: StepError): Recorder => {
  const rows: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  return {
    rows,
    stateAtRecord,
    record: async (changes) => {
      stateAtRecord.push(files.written.get(STATE_PATH));
      if (refused !== undefined) return err(refused);
      rows.push(...changes);
      return ok(undefined);
    },
  };
};

type Run = { readonly files: FilesFake; readonly seen: Recorder; readonly result: Result<SourceRun, StepError> };

const sync = async (
  texts: Readonly<Record<string, string>>,
  lists: ReadonlyArray<SharePointList> = [list()],
  options: { readonly dryRun?: boolean; readonly refused?: StepError; readonly failWrites?: string } = {}
): Promise<Run> => {
  const files = createFilesFake({ texts, failWritesMatching: options.failWrites });
  const seen = recorder(files, options.refused);
  const reader = createListReaderFake({ lists: { 'site-1': lists }, columns: { projects: COLUMNS }, rows: { projects: ROWS } });
  const result = await createSyncLists({ reader, files, clock: createClockFake('2026-09-12T14:00:00Z'), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb' })(
    {
      site: SITE,
      dryRun: options.dryRun ?? false,
      concurrency: 1,
      recordChanges: seen.record,
    }
  );
  return { files, seen, result };
};

const COMMON = { sourceKind: 'lists', source: 'Espace Contoso (lists)', key: 'projects', who: 'unknown' } as const;

describe('the rows of the lists of a site', () => {
  it('a list new on the site gives an added row with its table and the time of its newest row', async () => {
    const { seen } = await sync({});

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'added', what: [], when: WHEN, path: NOTE }]);
  });

  it('a change to the rows gives an updated row for its content, with no move of the table', async () => {
    const { seen } = await sync(known());

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['content'], when: WHEN, path: NOTE }]);
  });

  it('a list with a new name and the same rows gives a moved row from the table before, which goes under the archive', async () => {
    const { seen } = await sync(known({ ...RECORDED, fingerprint: SAME }), [list('Portfolio')]);

    expect(seen.rows).toEqual([
      {
        ...COMMON,
        kind: 'moved',
        what: [],
        when: WHEN,
        path: 'SharePoint lists/Espace Contoso/Portfolio.md',
        previousPath: NOTE,
        archivePath: `_archive/2026-09-12/${NOTE}`,
      },
    ]);
  });

  it('a list gone from the site gives a removed row with the place of its table under the archive', async () => {
    const { seen } = await sync(known(), []);

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'removed', what: [], path: NOTE, archivePath: `_archive/2026-09-12/${NOTE}` }]);
  });

  it('a list that would not write gives no row', async () => {
    const { seen } = await sync({}, [list()], { failWrites: 'Projects.md' });

    expect(seen.rows).toStrictEqual([]);
  });

  it('a dry run gives no row', async () => {
    const { seen } = await sync({}, [list()], { dryRun: true });

    expect(seen.rows).toStrictEqual([]);
  });

  it('the rows of a window go to the change file before the state that holds them is saved', async () => {
    const { seen } = await sync({});

    expect(seen.stateAtRecord).toStrictEqual([undefined]);
  });

  it('a change file that refuses the rows stops the lists before their state is saved', async () => {
    const { files, result } = await sync({}, [list()], { refused: { step: 'recordChanges', cause: 'write-failed', message: 'cannot write the change file' } });

    expect(result.ok).toBe(false);
    expect(files.written.has(STATE_PATH)).toBe(false);
  });
});

describe('the ids of the table of a list', () => {
  it('the table of a list names the ids of the list and of its site', async () => {
    const { files } = await sync({});

    expect(files.written.get(`kb/${NOTE}`)).toContain('list_id: projects\nsite_id: site-1\n');
  });

  it('the first run after the ids adds them to the tables on disk, with no row', async () => {
    const { files, seen } = await sync(known({ ...RECORDED, fingerprint: SAME }));

    expect(files.written.get(`kb/${NOTE}`)).toBe('---\nlist: Projects\nlist_id: projects\nsite_id: site-1\n---\n\n# Projects\n');
    expect(seen.rows).toStrictEqual([]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').idsStamped).toBe(true);
  });

  it('lists whose tables have their ids do not add them again', async () => {
    const { files } = await sync(known({ ...RECORDED, fingerprint: SAME }, (state) => ({ ...state, idsStamped: true })));

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });

  it('a table that will not take its ids is named as failed, and the next run tries again', async () => {
    const { files, result } = await sync(known({ ...RECORDED, fingerprint: SAME }), [list()], { failWrites: 'Projects.md' });

    expect(result.ok && result.value.notes.failed).toStrictEqual([{ path: 'Projects', reason: `its note did not get its ids: cannot write kb/${NOTE}` }]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').idsStamped).toBeUndefined();
  });

  it('a dry run adds no id', async () => {
    const { files } = await sync(known({ ...RECORDED, fingerprint: SAME }), [list()], { dryRun: true });

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });
});
