import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyNotebookState, serializeNotebookState, withPage } from '../domain/notebook-state.ts';
import type { NotebookState, PageRecord } from '../domain/notebook-state.ts';
import type { Notebook, NotebookPage, NotebookSection } from '../domain/onenote.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import type { NotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncNotebook } from './sync-notebook.ts';
import type { SourceRun } from './sync-site.ts';

const NOTEBOOK: Notebook = { id: '1-nb', name: 'Northwind Notebook', webUrl: 'https://tenant.sharepoint.com/nb', site: { id: 'site-1', name: 'Northwind' } };
const ROOT = 'kb/OneNote/Northwind Notebook';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const NOTE = 'OneNote/Northwind Notebook/Meetings/Kick-off.md';
const WHEN = '2026-09-01T10:00:00Z';
const MEETINGS: NotebookSection = { id: 'sec-m', name: 'Meetings', group: '' };

const page = (over: Partial<NotebookPage> = {}): NotebookPage => ({
  id: 'a',
  title: 'Kick-off',
  created: '2026-08-01T09:00:00Z',
  lastModified: WHEN,
  webUrl: 'https://tenant.sharepoint.com/a',
  ...over,
});

const OLD_NOTE = '---\nnotebook: Northwind Notebook\n---\n\n# Kick-off\n';

const RECORDED: PageRecord = { file: `kb/${NOTE}`, lastModified: '2026-08-20T10:00:00Z', title: 'Kick-off', section: 'sec-m' };

// The notebook as the run before left it: one page, its note on disk.
const known = (record: PageRecord = RECORDED, change: (state: NotebookState) => NotebookState = (state) => state): Readonly<Record<string, string>> => ({
  [STATE_PATH]: serializeNotebookState(change(withPage(emptyNotebookState(NOTEBOOK), 'a', record))),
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

type Run = { readonly files: FilesFake; readonly seen: Recorder; readonly result: Result<SourceRun, StepError>; readonly reader: NotebookReaderFake };

const sync = async (
  texts: Readonly<Record<string, string>>,
  listed: { readonly sections?: ReadonlyArray<NotebookSection>; readonly pages?: ReadonlyArray<NotebookPage> } = {},
  options: { readonly dryRun?: boolean; readonly refused?: StepError; readonly failWrites?: string } = {}
): Promise<Run> => {
  const files = createFilesFake({ texts, failWritesMatching: options.failWrites });
  const seen = recorder(files, options.refused);
  const sections = listed.sections ?? [MEETINGS];
  const reader = createNotebookReaderFake({ sections: { '1-nb': sections }, pages: Object.fromEntries(sections.map((section) => [section.id, listed.pages ?? [page()]])) });
  const result = await createSyncNotebook({
    reader,
    files,
    clock: createClockFake('2026-09-12T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({
    notebook: NOTEBOOK,
    dryRun: options.dryRun ?? false,
    concurrency: 1,
    recordChanges: seen.record,
  });
  return { files, seen, result, reader };
};

const COMMON = { sourceKind: 'notebook', source: 'Northwind Notebook', key: 'a', who: 'unknown' } as const;

describe('the rows of the pages of a notebook', () => {
  it('a page new in the notebook gives an added row with its note and the time of the change', async () => {
    const { seen } = await sync({});

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'added', what: [], when: WHEN, path: NOTE }]);
  });

  it('an edit gives an updated row for its content, with no move of the note', async () => {
    const { seen } = await sync(known());

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['content'], when: WHEN, path: NOTE }]);
  });

  it('a new title gives an updated row from the note before, which goes under the archive', async () => {
    const { seen } = await sync(known(), { pages: [page({ title: 'Launch' })] });

    expect(seen.rows).toEqual([
      {
        ...COMMON,
        kind: 'updated',
        what: ['content'],
        when: WHEN,
        path: 'OneNote/Northwind Notebook/Meetings/Launch.md',
        previousPath: NOTE,
        archivePath: `_archive/2026-09-12/${NOTE}`,
      },
    ]);
  });

  it('a section with a new name moves its page with no change to the page', async () => {
    const { seen } = await sync(known({ ...RECORDED, lastModified: WHEN }), { sections: [{ ...MEETINGS, name: 'Minutes' }] });

    expect(seen.rows).toEqual([
      { ...COMMON, kind: 'moved', what: [], when: WHEN, path: 'OneNote/Northwind Notebook/Minutes/Kick-off.md', previousPath: NOTE, archivePath: `_archive/2026-09-12/${NOTE}` },
    ]);
  });

  it('a page gone from the notebook gives a removed row with the place of its note under the archive', async () => {
    const { seen } = await sync(known(), { pages: [] });

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'removed', what: [], path: NOTE, archivePath: `_archive/2026-09-12/${NOTE}` }]);
  });

  it('a page that would not write gives no row', async () => {
    const { seen } = await sync({}, {}, { failWrites: 'Kick-off.md' });

    expect(seen.rows).toStrictEqual([]);
  });

  it('a dry run gives no row', async () => {
    const { seen } = await sync({}, {}, { dryRun: true });

    expect(seen.rows).toStrictEqual([]);
  });

  it('the rows of a window go to the change file before the state that holds them is saved', async () => {
    const { seen } = await sync({});

    expect(seen.stateAtRecord).toStrictEqual([undefined]);
  });

  it('a change file that refuses the rows stops the notebook before its state is saved', async () => {
    const { files, result } = await sync({}, {}, { refused: { step: 'recordChanges', cause: 'write-failed', message: 'cannot write the change file' } });

    expect(result.ok).toBe(false);
    expect(files.written.has(STATE_PATH)).toBe(false);
  });
});

describe('the ids of the note of a page', () => {
  it('the note of a page names the ids of the page, of its section and of its notebook', async () => {
    const { files } = await sync({});

    expect(files.written.get(`kb/${NOTE}`)).toContain('page_id: a\nsection_id: sec-m\nnotebook_id: "1-nb"\n');
  });

  it('the first run after the ids adds them to the notes on disk, with no read of the page and no row', async () => {
    const { files, seen, reader } = await sync(known({ ...RECORDED, lastModified: WHEN }));

    expect(files.written.get(`kb/${NOTE}`)).toBe('---\nnotebook: Northwind Notebook\npage_id: a\nsection_id: sec-m\nnotebook_id: "1-nb"\n---\n\n# Kick-off\n');
    expect(reader.calls.filter((call) => call.startsWith('pageMarkdown'))).toStrictEqual([]);
    expect(seen.rows).toStrictEqual([]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').idsStamped).toBe(true);
  });

  it('a notebook whose notes have their ids does not add them again', async () => {
    const { files } = await sync(known({ ...RECORDED, lastModified: WHEN }, (state) => ({ ...state, idsStamped: true })));

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });

  it('a note that will not take its ids is named as failed, and the next run tries again', async () => {
    const { files, result } = await sync(known({ ...RECORDED, lastModified: WHEN }), {}, { failWrites: 'Kick-off.md' });

    expect(result.ok && result.value.notes.failed).toStrictEqual([{ path: 'Kick-off', reason: `its note did not get its ids: cannot write kb/${NOTE}` }]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').idsStamped).toBeUndefined();
  });

  it('a dry run adds no id', async () => {
    const { files } = await sync(known({ ...RECORDED, lastModified: WHEN }), {}, { dryRun: true });

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });
});
