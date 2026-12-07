import { describe, expect, it } from 'bun:test';
import { assembleDirectory } from '../domain/directory.ts';
import { freeSegment } from '../domain/kb-path.ts';
import { emptyPeopleState, serializePeopleState, withPerson } from '../domain/people-state.ts';
import type { Person } from '../domain/person.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import type { PeopleReaderFake, PeopleReaderSeed } from '../test-helpers/people-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import type { StepError } from './ports/step-error.ts';
import type { TeamSummary } from './ports/team-reader.ts';
import { createSyncPeople } from './sync-people.ts';
import type { RunNotes, RunSummary } from './sync-site.ts';

const ROOT = 'kb/People';
const STATE_PATH = `${ROOT}/.sync-state.json`;

const person = (id: string, name: string, over: Partial<Person> = {}): Person => ({
  id,
  name,
  title: '',
  department: '',
  email: `${id}@example.com`,
  phones: [],
  office: '',
  enabled: true,
  member: true,
  manager: undefined,
  ...over,
});

const DANA = person('dana', 'Dana Farrow', { title: 'CEO' });
const JANE = person('jane', 'Jane Doe', { title: 'Head of Operations', manager: { id: 'dana', name: 'Dana Farrow' } });
const GUEST = person('guest', 'Outside Consultant', { member: false });

const ALL = { id: 'team-all', name: 'NORTHWIND EMPLOYEES' };
const LEAD = { id: 'team-lead', name: 'Leadership' };

const ROSTERS = {
  'team-all': [
    { userId: 'dana', name: 'Dana Farrow' },
    { userId: 'jane', name: 'Jane Doe' },
    { userId: 'guest', name: 'Outside Consultant' },
  ],
  'team-lead': [
    { userId: 'dana', name: 'Dana Farrow' },
    { userId: 'jane', name: 'Jane Doe' },
  ],
};

const PROFILES = { dana: DANA, jane: JANE, guest: GUEST };

const run = async (
  seeds: { reader?: PeopleReaderSeed; files?: FilesFakeSeed; teams?: ReadonlyArray<TeamSummary>; failTeams?: StepError; dryRun?: boolean; concurrency?: number } = {}
): Promise<{
  summary: RunSummary;
  source: string;
  notes: RunNotes;
  files: FilesFake;
  logger: LoggerFake;
  reader: PeopleReaderFake;
  progress: ProgressFake;
  ok: boolean;
  error?: StepError;
}> => {
  const files = createFilesFake(seeds.files);
  const logger = createLoggerFake();
  const progress = createProgressFake();
  const reader = createPeopleReaderFake({ members: ROSTERS, profiles: PROFILES, ...seeds.reader });
  const syncPeople = createSyncPeople({
    reader,
    teams: { listTeams: async () => (seeds.failTeams === undefined ? ok(seeds.teams ?? [ALL, LEAD]) : { ok: false, error: { kind: 'auth', message: seeds.failTeams.message } }) },
    files,
    clock: createClockFake('2026-09-11T14:00:00Z'),
    logger,
    progress,
    kbRoot: 'kb',
  });
  const outcome = await syncPeople({ dryRun: seeds.dryRun ?? false, concurrency: seeds.concurrency ?? 4 });
  const empty = {
    summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
    source: 'People',
    notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  };
  return outcome.ok ? { ...outcome.value, files, logger, reader, progress, ok: true } : { ...empty, files, logger, reader, progress, ok: false, error: outcome.error };
};

const stateOf = (files: FilesFake): { lastRun: string; people: Record<string, { file: string; name: string; fingerprint: string }> } =>
  JSON.parse(files.written.get(STATE_PATH) ?? '{}');

const fingerprintOf = (id: string, people: ReadonlyArray<Person>, teams: Record<string, ReadonlyArray<string>>): string =>
  assembleDirectory(people, teams).find((entry) => entry.person.id === id)?.fingerprint ?? '';

describe('syncing the people directory', () => {
  it('the run names its kind of source, people, for the file of the problems of the run', async () => {
    const ran = await run();

    expect(ran).toMatchObject({ kind: 'people' });
  });

  it('a first run reads every Team roster, one profile per person, and writes a page per colleague and the org chart', async () => {
    const done = await run();

    expect(done.summary.converted).toBe(2);
    expect(done.reader.calls.filter((call) => call.startsWith('profile:')).toSorted((left, right) => left.localeCompare(right))).toEqual([
      'profile:dana',
      'profile:guest',
      'profile:jane',
    ]);
    expect(new Set(done.files.written.keys())).toEqual(new Set([`${ROOT}/.sync-state.json`, `${ROOT}/Dana Farrow.md`, `${ROOT}/Jane Doe.md`, `${ROOT}/_org-chart.md`]));
    expect(done.files.written.get(`${ROOT}/Jane Doe.md`)).toContain('Reports to [Dana Farrow](<Dana Farrow.md>)');
    expect(done.files.written.get(`${ROOT}/Jane Doe.md`)).toContain('teams:\n  - Leadership\n  - NORTHWIND EMPLOYEES');
    expect(done.files.written.get(`${ROOT}/_org-chart.md`)).toContain('- [Dana Farrow](<Dana Farrow.md>), CEO\n  - [Jane Doe](<Jane Doe.md>), Head of Operations');
    expect(stateOf(done.files).people['jane']).toMatchObject({ file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe' });
  });

  it('a guest is read and left out, and never counted as anyone`s report', async () => {
    const done = await run();

    expect(done.files.written.has(`${ROOT}/Outside Consultant.md`)).toBe(false);
    expect(done.files.written.get(`${ROOT}/Dana Farrow.md`)).not.toContain('Outside Consultant');
  });

  it('a second run reads every profile again and writes only the people whose profile changed', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: 'stale' }
    );
    const done = await run({ files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });

    expect(done.reader.calls.filter((call) => call.startsWith('profile:'))).toHaveLength(3);
    expect(done.summary.converted).toBe(1);
    expect(done.files.writeLog.filter((path) => path.endsWith('.md'))).toEqual([`${ROOT}/Jane Doe.md`, `${ROOT}/_org-chart.md`]);
    expect(done.files.written.get(`${ROOT}/Jane Doe.md`)).toContain('Reports to [Dana Farrow](<Dana Farrow.md>)');
  });

  // The page of a manager lists each report by name, linked to the report's page, so a renamed report
  // is a change to it as well.
  it('a report who is renamed has the page of their manager written again, with the new name and link', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [DANA, JANE], teams) }
    );
    const done = await run({
      reader: { profiles: { ...PROFILES, jane: { ...JANE, name: 'Jane Doe-Smith' } } },
      files: { texts: { [STATE_PATH]: serializePeopleState(state), [`${ROOT}/Jane Doe.md`]: 'a page' } },
    });

    expect(done.files.written.get(`${ROOT}/Dana Farrow.md`)).toContain('- [Jane Doe-Smith](<Jane Doe-Smith.md>)');
  });

  // A page links its manager only while the manager has a page, so the people under a manager who
  // left are written again with the name as text, not as a link to a page put aside.
  it('a manager who leaves has the pages of the people who reported to them written again, naming them as text', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [DANA, JANE], teams) }
    );
    const done = await run({
      reader: { profiles: { ...PROFILES, dana: { ...DANA, enabled: false } } },
      files: { texts: { [STATE_PATH]: serializePeopleState(state), [`${ROOT}/Dana Farrow.md`]: 'a page' } },
    });

    expect(done.files.written.get(`${ROOT}/Jane Doe.md`)).toContain('Reports to Dana Farrow.');
  });

  // A manager whose profile will not read this run still has a page on disk, so the pages of the
  // reports keep their link and are not written again for it.
  it('a manager whose profile cannot be read keeps the link on the pages of the reports, and none is written again for it', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [DANA, JANE], teams) }
    );
    const texts = { [STATE_PATH]: serializePeopleState(state) };
    const quiet = await run({ reader: { failProfiles: ['dana'] }, files: { texts } });
    const edited = await run({ reader: { failProfiles: ['dana'], profiles: { ...PROFILES, jane: { ...JANE, title: 'COO' } } }, files: { texts } });

    expect(quiet.files.writeLog.filter((path) => path.endsWith('Jane Doe.md'))).toStrictEqual([]);
    expect(edited.files.written.get(`${ROOT}/Jane Doe.md`)).toContain('Reports to [Dana Farrow](<Dana Farrow.md>)');
  });

  // A manager with no page yet whose profile will not read has no page to link to, so the pages of the
  // reports stay as they are until the profile reads and the page is written.
  it('a manager new to the rosters whose profile cannot be read leaves the pages of the reports as they are until it reads', async () => {
    const teams = { jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(emptyPeopleState(), 'jane', { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [JANE], teams) });
    const unread = await run({ reader: { failProfiles: ['dana'] }, files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });
    const read = await run({ files: { texts: Object.fromEntries(unread.files.written) } });

    expect(unread.files.writeLog.filter((path) => path.endsWith('Jane Doe.md'))).toStrictEqual([]);
    expect(read.files.written.get(`${ROOT}/Jane Doe.md`)).toContain('Reports to [Dana Farrow](<Dana Farrow.md>)');
  });

  // The org chart is drawn from the profiles that read, so a run that wrote a page while a manager's
  // profile would not read drew it without them. No page changes when the profile reads again.
  it('an org chart drawn while a manager could not be read is drawn again with them once their profile reads', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [DANA, JANE], teams) }
    );
    const promoted = { ...PROFILES, jane: { ...JANE, title: 'COO' } };
    const edited = await run({ reader: { failProfiles: ['dana'], profiles: promoted }, files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });
    const healed = await run({ reader: { profiles: promoted }, files: { texts: Object.fromEntries(edited.files.written) } });

    expect(edited.files.written.get(`${ROOT}/_org-chart.md`)).not.toContain('Dana Farrow');
    expect(healed.files.writeLog.filter((path) => path.endsWith('Jane Doe.md'))).toStrictEqual([]);
    expect(healed.files.written.get(`${ROOT}/_org-chart.md`)).toContain('- [Dana Farrow](<Dana Farrow.md>), CEO\n  - [Jane Doe](<Jane Doe.md>), COO');
  });

  it('a run where nobody changed writes nothing but its own state file', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const state = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [DANA, JANE], teams) }
    );
    const done = await run({ files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });

    expect(done.summary.converted).toBe(0);
    expect(done.files.writeLog).toEqual([STATE_PATH]);
    expect(stateOf(done.files).lastRun).toBe('2026-09-11T14:00:00Z');
  });

  it('a person who has left every Team, or whose account is disabled, is put aside in the archive and named in the report', async () => {
    const state = withPerson(withPerson(emptyPeopleState(), 'gone', { file: `${ROOT}/Left Already.md`, name: 'Left Already', fingerprint: 'x' }), 'off', {
      file: `${ROOT}/Switched Off.md`,
      name: 'Switched Off',
      fingerprint: 'y',
    });
    const rosters = { 'team-all': [...ROSTERS['team-all'], { userId: 'off', name: 'Switched Off' }], 'team-lead': ROSTERS['team-lead'] };
    const done = await run({
      reader: { members: rosters, profiles: { ...PROFILES, off: person('off', 'Switched Off', { enabled: false }) } },
      files: { texts: { [STATE_PATH]: serializePeopleState(state), [`${ROOT}/Left Already.md`]: 'a page', [`${ROOT}/Switched Off.md`]: 'a page' } },
    });

    expect(done.summary.archived).toBe(2);
    expect(done.notes.archived).toEqual([
      { path: 'Left Already', reason: 'no longer in the directory' },
      { path: 'Switched Off', reason: 'no longer in the directory' },
    ]);
    expect(done.files.moves.map((move) => move.to)).toEqual(['kb/_archive/2026-09-11/People/Left Already.md', 'kb/_archive/2026-09-11/People/Switched Off.md']);
    expect(Object.keys(stateOf(done.files).people).toSorted((left, right) => left.localeCompare(right))).toEqual(['dana', 'jane']);
  });

  it('a person whose name changed is written under the new name, and the page under the old one is put aside', async () => {
    const state = withPerson(emptyPeopleState(), 'jane', { file: `${ROOT}/Jane Smith.md`, name: 'Jane Smith', fingerprint: 'old' });
    const done = await run({ files: { texts: { [STATE_PATH]: serializePeopleState(state), [`${ROOT}/Jane Smith.md`]: 'the old page' } } });

    expect(done.files.written.has(`${ROOT}/Jane Doe.md`)).toBe(true);
    expect(done.files.moves).toEqual([{ from: `${ROOT}/Jane Smith.md`, to: 'kb/_archive/2026-09-11/People/Jane Smith.md' }]);
  });

  it('a person renamed in the same run as a namesake puts only their own old page aside, and the namesake is rewritten in the page their record names', async () => {
    // Where the namesake was put while the renamed person held the plain name.
    const namesakeFile = `${ROOT}/${freeSegment('Jane Doe.md', 'jane-b', (name) => name === 'Jane Doe.md')}`;
    const state = withPerson(withPerson(emptyPeopleState(), 'jane', { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: 'stale' }), 'jane-b', {
      file: namesakeFile,
      name: 'Jane Doe',
      fingerprint: 'stale',
    });
    const done = await run({
      reader: {
        members: {
          'team-all': [
            { userId: 'jane', name: 'Jane Smith' },
            { userId: 'jane-b', name: 'Jane Doe' },
          ],
        },
        profiles: { jane: person('jane', 'Jane Smith'), 'jane-b': person('jane-b', 'Jane Doe', { title: 'Head of Finance' }) },
      },
      files: { texts: { [STATE_PATH]: serializePeopleState(state), [`${ROOT}/Jane Doe.md`]: 'the page as it was', [namesakeFile]: 'the namesake as it was' } },
    });

    const recorded = stateOf(done.files).people['jane-b']?.file ?? '';
    expect(done.files.written.get(recorded)).toContain('Head of Finance');
    expect(done.files.moves).toEqual([{ from: `${ROOT}/Jane Doe.md`, to: 'kb/_archive/2026-09-11/People/Jane Doe.md' }]);
    expect(done.files.written.get('kb/_archive/2026-09-11/People/Jane Doe.md')).toBe('the page as it was');
  });

  it('a person renamed while their namesake changes puts only their own old page aside, and the namesake is rewritten in the file their record names', async () => {
    // Where the namesake was put while the renamed person held the plain name.
    const namesakeFile = `${ROOT}/${freeSegment('Sam Lee.md', 'namesake', (name) => name === 'Sam Lee.md')}`;
    const renamed = { file: `${ROOT}/Sam Lee.md`, name: 'Sam Lee', fingerprint: 'old' };
    const namesake = { file: namesakeFile, name: 'Sam Lee', fingerprint: 'old' };
    const state = withPerson(withPerson(emptyPeopleState(), 'renamed', renamed), 'namesake', namesake);
    // Sam Lee sorts before Sam Park, so the namesake is written a window before the renamed person's old page is put aside.
    const done = await run({
      reader: {
        members: {
          'team-all': [
            { userId: 'renamed', name: 'Sam Park' },
            { userId: 'namesake', name: 'Sam Lee' },
          ],
        },
        profiles: { renamed: person('renamed', 'Sam Park'), namesake: person('namesake', 'Sam Lee', { title: 'Head of Finance' }) },
      },
      files: { texts: { [STATE_PATH]: serializePeopleState(state), [renamed.file]: 'the page as it was', [namesake.file]: 'the namesake as it was' } },
      concurrency: 1,
    });

    const recorded = stateOf(done.files).people['namesake']?.file ?? '';
    expect(done.files.written.get(recorded)).toContain('Head of Finance');
    expect(done.files.moves).toEqual([{ from: renamed.file, to: 'kb/_archive/2026-09-11/People/Sam Lee.md' }]);
    expect(done.files.written.get('kb/_archive/2026-09-11/People/Sam Lee.md')).toBe('the page as it was');
  });

  it('three colleagues sharing a name each get a page of their own, even when their ids open alike', async () => {
    const ids = ['janedoe-1', 'janedoe-2', 'janedoe-3'];
    const done = await run({
      reader: { members: { 'team-all': ids.map((id) => ({ userId: id, name: 'Jane Doe' })) }, profiles: Object.fromEntries(ids.map((id) => [id, person(id, 'Jane Doe')])) },
      teams: [ALL],
    });

    expect(new Set(Object.values(stateOf(done.files).people).map((record) => record.file)).size).toBe(3);
  });

  it('a profile that cannot be read is reported as failed, and that person is neither written nor put aside', async () => {
    const state = withPerson(emptyPeopleState(), 'jane', { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: 'whatever' });
    const done = await run({ reader: { failProfiles: ['jane'] }, files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });

    expect(done.summary).toMatchObject({ converted: 1, failed: 1, archived: 0 });
    expect(done.notes.failed).toEqual([{ path: 'Jane Doe', reason: 'no such user: jane' }]);
    expect(done.files.moves).toHaveLength(0);
    expect(stateOf(done.files).people['jane']).toBeDefined();
  });

  it('a page that will not write is reported as failed rather than recorded as written', async () => {
    const done = await run({ files: { failWritesMatching: 'Jane Doe' } });

    expect(done.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(done.notes.failed).toEqual([{ path: 'Jane Doe', reason: `cannot write ${ROOT}/Jane Doe.md` }]);
    expect(stateOf(done.files).people['jane']).toBeUndefined();
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'person.failed', meta: { person: 'jane', cause: 'write-failed' } });
  });

  // Every profile is read on every run, since the rosters are read whole. One that Graph will not hand
  // over is named as a failure for three runs, then once as given up, and the state stays as it is.
  it('a profile that cannot be read three runs running is named once as given up, and every run after hands it on', async () => {
    const failing = async (carried?: Awaited<ReturnType<typeof run>>): ReturnType<typeof run> =>
      run({ reader: { failProfiles: ['jane'] }, files: { texts: carried === undefined ? {} : { [STATE_PATH]: carried.files.written.get(STATE_PATH) ?? '' } } });
    const third = await failing(await failing(await failing()));
    const fourth = await failing(third);
    const jane = [{ path: 'Jane Doe', reason: 'no such user: jane' }];

    expect(third.notes.gaveUp).toEqual(jane);
    expect(third.notes.failed).toHaveLength(0);
    expect(third.summary.failed).toBe(1);
    expect(fourth.summary.failed).toBe(0);
    expect(fourth.notes.givenUp).toEqual(jane);
    expect(fourth.notes.gaveUp).toBeUndefined();
    expect(fourth.files.written.get(STATE_PATH)).toBe(third.files.written.get(STATE_PATH));
  });

  it('a profile read again after a failed run leaves nothing behind to count', async () => {
    const first = await run({ reader: { failProfiles: ['jane'] } });
    const second = await run({ files: { texts: { [STATE_PATH]: first.files.written.get(STATE_PATH) ?? '' } } });

    expect(JSON.parse(first.files.written.get(STATE_PATH) ?? '{}').retry).toEqual({ jane: { attempts: 1, version: 'unread', name: 'Jane Doe', reason: 'no such user: jane' } });
    expect(JSON.parse(second.files.written.get(STATE_PATH) ?? '{}').retry).toBeUndefined();
  });

  // Given up on, then gone from the source: nobody can fix it now, and named as failed it would stay in
  // every report.
  it('a colleague given up on who then left every roster is no longer named as given up', async () => {
    const state = { ...emptyPeopleState(), retry: { gone: { attempts: 3, version: 'unread', name: 'Former colleague', reason: 'no such user: gone' } } };
    const done = await run({ files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });

    expect(done.notes.givenUp).toHaveLength(0);
    expect(JSON.parse(done.files.written.get(STATE_PATH) ?? '{}').retry).toBeUndefined();
  });

  it('a page that will not write three runs running is left alone by the fourth', async () => {
    const failing = async (carried?: Awaited<ReturnType<typeof run>>): ReturnType<typeof run> =>
      run({ files: { texts: carried === undefined ? {} : { [STATE_PATH]: carried.files.written.get(STATE_PATH) ?? '' }, failWritesMatching: 'Jane Doe' } });
    const third = await failing(await failing(await failing()));
    const fourth = await failing(third);

    expect(third.notes.gaveUp).toEqual([{ path: 'Jane Doe', reason: `cannot write ${ROOT}/Jane Doe.md` }]);
    expect(fourth.summary.failed).toBe(0);
    expect(fourth.logger.calls.some((call) => call.event === 'person.failed')).toBe(false);
    expect(fourth.notes.givenUp).toEqual([{ path: 'Jane Doe', reason: `cannot write ${ROOT}/Jane Doe.md` }]);
  });

  it('the progress line counts everyone the rosters named, once, by name', async () => {
    const done = await run({ concurrency: 2 });

    expect(done.progress.started).toEqual([{ total: 3, what: 'People' }]);
    expect(done.progress.steps.toSorted((left, right) => left.localeCompare(right))).toEqual(['Dana Farrow', 'Jane Doe', 'Outside Consultant']);
    expect(done.progress.dones).toHaveLength(1);
  });

  it('pages are written a window at a time and the state saved once per window, so a stopped run resumes without rewriting them', async () => {
    const done = await run({ concurrency: 1 });

    expect(done.files.writeLog.filter((path) => path === STATE_PATH)).toHaveLength(3);
  });

  it('a page that will not move aside is logged and the run carries on, whether it was a rename or a leaver', async () => {
    const state = withPerson(withPerson(emptyPeopleState(), 'jane', { file: `${ROOT}/Jane Smith.md`, name: 'Jane Smith', fingerprint: 'old' }), 'gone', {
      file: `${ROOT}/Left Already.md`,
      name: 'Left Already',
      fingerprint: 'x',
    });
    const done = await run({ files: { texts: { [STATE_PATH]: serializePeopleState(state) }, failMoveWith: { kind: 'write-failed', path: 'x', message: 'disk is read-only' } } });

    expect(done.ok).toBe(true);
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'supersede.failed', meta: { path: `${ROOT}/Jane Smith.md`, cause: 'write-failed' } });
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'archive.failed', meta: { path: `${ROOT}/Left Already.md`, cause: 'write-failed' } });
  });

  it('the org chart is drawn again when someone left even if nobody else changed, and a chart that will not write is logged rather than failing the run', async () => {
    const teams = { dana: ['NORTHWIND EMPLOYEES', 'Leadership'], jane: ['NORTHWIND EMPLOYEES', 'Leadership'] };
    const settled = withPerson(
      withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: fingerprintOf('dana', [DANA, JANE], teams) }),
      'jane',
      { file: `${ROOT}/Jane Doe.md`, name: 'Jane Doe', fingerprint: fingerprintOf('jane', [DANA, JANE], teams) }
    );
    const withLeaver = withPerson(settled, 'gone', { file: `${ROOT}/Left Already.md`, name: 'Left Already', fingerprint: 'x' });

    const redrawn = await run({ files: { texts: { [STATE_PATH]: serializePeopleState(withLeaver), [`${ROOT}/Left Already.md`]: 'a page' } } });
    expect(redrawn.summary).toMatchObject({ converted: 0, archived: 1 });
    expect(redrawn.files.writeLog).toContain(`${ROOT}/_org-chart.md`);

    const unwritable = await run({ files: { failWritesMatching: '_org-chart' } });
    expect(unwritable.ok).toBe(true);
    expect(unwritable.logger.calls).toContainEqual({ level: 'warn', event: 'org-chart.failed', meta: { cause: 'write-failed' } });
  });

  it('a Team listing that fails ends the run naming the step, and so does a roster that cannot be read', async () => {
    const noTeams = await run({ failTeams: { step: 'x', cause: 'auth', message: 'sign-in has lapsed' } });
    expect(noTeams.ok).toBe(false);
    expect(noTeams.error).toEqual({ step: 'listTeams', cause: 'auth', message: 'sign-in has lapsed' });

    const noRoster = await run({ reader: { failMembers: { kind: 'transient', message: 'Graph is busy' } } });
    expect(noRoster.ok).toBe(false);
    expect(noRoster.error).toEqual({ step: 'listMembers', cause: 'transient', message: 'Graph is busy' });
  });

  it('a dry run reads the directory, says how many pages it would write, and writes nothing at all', async () => {
    const done = await run({ dryRun: true });

    expect(done.summary).toEqual({ converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 2 });
    expect(done.files.writeLog).toHaveLength(0);
  });

  it('a state file this version cannot read is started over rather than written back over', async () => {
    const done = await run({ files: { texts: { [STATE_PATH]: '{"version":99,"source":{"kind":"people","id":"people","name":"People"}}' } } });

    expect(done.summary.converted).toBe(2);
    expect(done.logger.calls.map((entry) => entry.event)).toContain('people-state.unreadable');
  });

  // An empty answer from Graph, a lost permission most often, would put aside every page in one run.
  // With people on record, the run stops there, and the pages stay as they are.
  it('rosters that name nobody, with people on record, stop the run and put no page aside', async () => {
    const DANA_FILE = `${ROOT}/Dana Farrow.md`;
    const JANE_FILE = `${ROOT}/Jane Doe.md`;
    const state = withPerson(withPerson(emptyPeopleState(), 'dana', { file: DANA_FILE, name: 'Dana Farrow', fingerprint: 'x' }), 'jane', {
      file: JANE_FILE,
      name: 'Jane Doe',
      fingerprint: 'y',
    });
    const texts = { [STATE_PATH]: serializePeopleState(state), [DANA_FILE]: 'Dana', [JANE_FILE]: 'Jane' };
    const noTeam = await run({ teams: [], files: { texts } });
    const noMember = await run({ reader: { members: { 'team-all': [], 'team-lead': [] } }, files: { texts } });

    expect(noTeam.ok).toBe(false);
    expect(noTeam.error).toEqual({
      step: 'listMembers',
      cause: 'empty',
      message: 'the Team rosters name nobody, and 2 people are on record: nothing was put aside. Check that the account can still read its Teams',
    });
    expect(noTeam.files.moves).toStrictEqual([]);
    expect(noMember.error?.cause).toBe('empty');
    expect(noMember.files.moves).toStrictEqual([]);
  });

  it('rosters that name nobody, with one person on record, say so in the singular', async () => {
    const state = withPerson(emptyPeopleState(), 'dana', { file: `${ROOT}/Dana Farrow.md`, name: 'Dana Farrow', fingerprint: 'x' });
    const done = await run({ teams: [], files: { texts: { [STATE_PATH]: serializePeopleState(state) } } });

    expect(done.error?.message).toBe('the Team rosters name nobody, and 1 person is on record: nothing was put aside. Check that the account can still read its Teams');
  });

  it('a state file that cannot be saved stops the run, whether or not there was anything to write', async () => {
    const busy = await run({ files: { failWritesMatching: '.sync-state.json' } });
    expect(busy.ok).toBe(false);
    expect(busy.error?.step).toBe('saveState');

    const idle = await run({ teams: [], files: { failWritesMatching: '.sync-state.json' } });
    expect(idle.ok).toBe(false);
    expect(idle.error?.step).toBe('saveState');
  });

  it('the log names people by their ids and counts, never by name, address or number', async () => {
    const done = await run({ reader: { failProfiles: ['jane'] } });

    const logged = JSON.stringify(done.logger.calls);
    expect(logged).not.toContain('Jane');
    expect(logged).not.toContain('example.com');
  });
});

// A page that will not move aside leaves the record all the same, so the source hands it on, and
// the ledger keeps the move owed, as Teams and To Do do.
describe('handing on the page of someone who left', () => {
  const LEFT = `${ROOT}/Left Already.md`;

  it('the page of someone no longer in the directory that will not move aside is handed on, so its move stays owed', async () => {
    const handed: string[] = [];
    const state = withPerson(emptyPeopleState(), 'gone', { file: LEFT, name: 'Left Already', fingerprint: 'x' });
    const syncPeople = createSyncPeople({
      reader: createPeopleReaderFake({ members: ROSTERS, profiles: PROFILES }),
      teams: { listTeams: async () => ok([ALL, LEAD]) },
      files: createFilesFake({
        texts: { [STATE_PATH]: serializePeopleState(state), [LEFT]: 'the page as it was' },
        failMoveWith: { kind: 'write-failed', path: LEFT, message: 'held open' },
      }),
      clock: createClockFake('2026-09-11T14:00:00Z'),
      logger: createLoggerFake(),
      progress: createProgressFake(),
      kbRoot: 'kb',
      writeDown: async (missed) => {
        handed.push(...missed.map((entry) => entry.path));
      },
    });

    const outcome = await syncPeople({ dryRun: false, concurrency: 4 });

    expect(outcome.ok).toBe(true);
    expect(handed).toEqual([LEFT]);
  });
});

// A file a source lets go that would not move under the archive leaves the record all the same, so it
// is handed on, and the ledger keeps its move owed.
describe('handing on the earlier page of someone renamed', () => {
  const OLD = `${ROOT}/Jane Smith.md`;

  it('the earlier page of someone renamed in the directory is handed on when it will not move aside', async () => {
    const handed: string[] = [];
    const state = withPerson(emptyPeopleState(), 'jane', { file: OLD, name: 'Jane Smith', fingerprint: 'old' });
    const syncPeople = createSyncPeople({
      reader: createPeopleReaderFake({ members: ROSTERS, profiles: PROFILES }),
      teams: { listTeams: async () => ok([ALL, LEAD]) },
      files: createFilesFake({
        texts: { [STATE_PATH]: serializePeopleState(state), [OLD]: 'the page as it was' },
        failMoveWith: { kind: 'write-failed', path: OLD, message: 'held open' },
      }),
      clock: createClockFake('2026-09-11T14:00:00Z'),
      logger: createLoggerFake(),
      progress: createProgressFake(),
      kbRoot: 'kb',
      writeDown: async (missed) => {
        handed.push(...missed.map((entry) => entry.path));
      },
    });

    const outcome = await syncPeople({ dryRun: false, concurrency: 4 });

    expect(outcome.ok).toBe(true);
    expect(handed).toEqual([OLD]);
  });
});
