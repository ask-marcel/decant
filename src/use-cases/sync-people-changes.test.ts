import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { assembleDirectory } from '../domain/directory.ts';
import { emptyPeopleState, serializePeopleState, withPerson } from '../domain/people-state.ts';
import type { PeopleState, PersonRecord } from '../domain/people-state.ts';
import type { Person } from '../domain/person.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncPeople } from './sync-people.ts';
import type { SourceRun } from './sync-site.ts';

const STATE_PATH = 'kb/People/.sync-state.json';
const NOTE = 'People/Jane Doe.md';
const OLD_NOTE = '---\nname: Jane Doe\n---\n\n# Jane Doe\n';
const TEAM = { id: 'team-all', name: 'Northwind' };

const person = (id: string, name: string, over: Partial<Person> = {}): Person => ({
  id,
  name,
  title: 'Head of Operations',
  department: 'Operations',
  email: `${id}@example.com`,
  phones: [],
  office: '',
  enabled: true,
  member: true,
  manager: undefined,
  ...over,
});

const JANE = person('jane', 'Jane Doe');
const DANA = person('dana', 'Dana Farrow');

// Jane as the run before wrote her, from her profile then and with no marks, the way a run before the
// rows kept her.
const recorded = (then: Person = JANE): PersonRecord => ({
  file: `kb/${NOTE}`,
  name: then.name,
  fingerprint: assembleDirectory([then], { [then.id]: [TEAM.name] }).find((entry) => entry.person.id === then.id)?.fingerprint ?? '',
});

const known = (record: PersonRecord, change: (state: PeopleState) => PeopleState = (state) => state): Readonly<Record<string, string>> => ({
  [STATE_PATH]: serializePeopleState(change(withPerson(emptyPeopleState(), 'jane', record))),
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
  people: ReadonlyArray<Person> = [JANE],
  options: { readonly dryRun?: boolean; readonly refused?: StepError; readonly failWrites?: string } = {}
): Promise<Run> => {
  const files = createFilesFake({ texts, failWritesMatching: options.failWrites });
  const seen = recorder(files, options.refused);
  const reader = createPeopleReaderFake({
    members: { 'team-all': people.map((one) => ({ userId: one.id, name: one.name })) },
    profiles: Object.fromEntries(people.map((one) => [one.id, one])),
  });
  const result = await createSyncPeople({
    reader,
    teams: { listTeams: async () => ok([TEAM]) },
    files,
    clock: createClockFake('2026-09-11T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({ dryRun: options.dryRun ?? false, concurrency: 1, recordChanges: seen.record });
  return { files, seen, result };
};

// The run after `first`, from what `first` left on disk.
const after = (first: Run): Readonly<Record<string, string>> => Object.fromEntries(first.files.written);

const COMMON = { sourceKind: 'people', source: 'People', key: 'jane', who: 'unknown' } as const;

describe('the rows of the people directory', () => {
  it('a person new in the directory gives an added row with their page and no time', async () => {
    const { seen } = await sync({});

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'added', what: [], path: NOTE }]);
  });

  it('a new title gives an updated row for the role, at the same page', async () => {
    const first = await sync({});

    const { seen } = await sync(after(first), [{ ...JANE, title: 'Chief Operating Officer' }]);

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['role'], path: NOTE }]);
  });

  it('a new phone number gives an updated row for the content', async () => {
    const first = await sync({});

    const { seen } = await sync(after(first), [{ ...JANE, phones: ['+31 6 0000 0000'] }]);

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['content'], path: NOTE }]);
  });

  it('a new department and a new office give one updated row for the role and the content', async () => {
    const first = await sync({});

    const { seen } = await sync(after(first), [{ ...JANE, department: 'Finance', office: 'Rotterdam' }]);

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['role', 'content'], path: NOTE }]);
  });

  it('a person that a run before the rows wrote gives an updated row for the content when their page changes', async () => {
    const { seen } = await sync(known(recorded()), [{ ...JANE, title: 'Chief Operating Officer' }]);

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['content'], path: NOTE }]);
  });

  it('a new name gives an updated row from the page before, which goes under the archive', async () => {
    const first = await sync({});

    const { seen } = await sync(after(first), [{ ...JANE, name: 'Jane Smith' }]);

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['content'], path: 'People/Jane Smith.md', previousPath: NOTE, archivePath: `_archive/2026-09-11/${NOTE}` }]);
  });

  it('a person gone from the directory gives a removed row with the place of their page under the archive', async () => {
    const { seen } = await sync(known(recorded()), [DANA]);

    expect(seen.rows.filter((row) => row.key === 'jane')).toEqual([{ ...COMMON, kind: 'removed', what: [], path: NOTE, archivePath: `_archive/2026-09-11/${NOTE}` }]);
  });

  it('a page that would not write gives no row', async () => {
    const { seen } = await sync({}, [JANE], { failWrites: 'Jane Doe.md' });

    expect(seen.rows).toStrictEqual([]);
  });

  it('a dry run gives no row', async () => {
    const { seen } = await sync({}, [JANE], { dryRun: true });

    expect(seen.rows).toStrictEqual([]);
  });

  it('the rows of a window go to the change file before the state that holds them is saved', async () => {
    const { seen } = await sync({});

    expect(seen.stateAtRecord).toStrictEqual([undefined]);
  });

  it('a change file that refuses the rows stops the directory before its state is saved', async () => {
    const { files, result } = await sync({}, [JANE], { refused: { step: 'recordChanges', cause: 'write-failed', message: 'cannot write the change file' } });

    expect(result.ok).toBe(false);
    expect(files.written.has(STATE_PATH)).toBe(false);
  });
});

describe('the id of the page of a person', () => {
  it('the page of a person names the id of the person', async () => {
    const { files } = await sync({});

    expect(files.written.get(`kb/${NOTE}`)).toContain('name: Jane Doe\nuser_id: jane\n');
  });

  it('the first run after the ids adds them to the pages on disk, with no row', async () => {
    const { files, seen } = await sync(known(recorded()));

    expect(files.written.get(`kb/${NOTE}`)).toBe('---\nname: Jane Doe\nuser_id: jane\n---\n\n# Jane Doe\n');
    expect(seen.rows).toStrictEqual([]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').idsStamped).toBe(true);
  });

  it('a directory whose pages have their ids does not add them again', async () => {
    const { files } = await sync(known(recorded(), (state) => ({ ...state, idsStamped: true })));

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });

  it('a page that will not take its id is named as failed, and the next run tries again', async () => {
    const { files, result } = await sync(known(recorded()), [JANE], { failWrites: 'Jane Doe.md' });

    expect(result.ok && result.value.notes.failed).toStrictEqual([{ path: 'Jane Doe', reason: `its note did not get its ids: cannot write kb/${NOTE}` }]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').idsStamped).toBeUndefined();
  });

  it('a dry run adds no id', async () => {
    const { files } = await sync(known(recorded()), [JANE], { dryRun: true });

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });
});
