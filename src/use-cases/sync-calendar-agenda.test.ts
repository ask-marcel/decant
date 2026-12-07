import { describe, expect, it } from 'bun:test';
import type { CalendarEvent, Occurrence } from '../domain/calendar-event.ts';
import type { Change } from '../domain/change-row.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { CalendarReaderError } from './ports/calendar-reader.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';

const AGENDA = 'kb/Calendar/_agenda.jsonl';
const SERIES_NOTE = 'Calendar/2026-09-07/Weekly sync.md';

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 's',
  subject: 'Weekly sync',
  kind: 'seriesMaster',
  start: '2026-09-07T09:00:00Z',
  end: '2026-09-07T10:00:00Z',
  allDay: false,
  cancelled: false,
  organizer: { name: 'Jane Doe', address: 'jane@example.com' },
  attendees: [],
  location: '',
  joinUrl: '',
  webLink: 'https://outlook.office365.com/owa/?itemid=s',
  recurrence: 'every week on Monday',
  response: 'accepted',
  categories: [],
  hasAttachments: false,
  lastModified: '2026-09-01T10:00:00Z',
  body: '',
  ...over,
});

const occurrence = (over: Partial<Occurrence> = {}): Occurrence => ({
  id: 'occ-14',
  seriesMasterId: 's',
  start: '2026-09-14T09:00:00Z',
  end: '2026-09-14T10:00:00Z',
  subject: 'Weekly sync',
  response: 'accepted',
  cancelled: false,
  lastModified: '2026-09-01T10:00:00Z',
  sensitivity: 'normal',
  showAs: 'busy',
  ...over,
});

type Recorder = { readonly rows: Change[]; readonly agendaAtRecord: Array<string | undefined>; readonly record: RecordChanges };

const recorder = (files: FilesFake, refused?: StepError): Recorder => {
  const rows: Change[] = [];
  const agendaAtRecord: Array<string | undefined> = [];
  return {
    rows,
    agendaAtRecord,
    record: async (changes) => {
      agendaAtRecord.push(files.written.get(AGENDA));
      if (refused !== undefined) return err(refused);
      rows.push(...changes);
      return ok(undefined);
    },
  };
};

type Run = {
  readonly changed?: ReadonlyArray<CalendarEvent>;
  readonly occurrences?: ReadonlyArray<Occurrence>;
  readonly failOccurrences?: CalendarReaderError;
  readonly record?: RecordChanges;
  readonly at?: string;
  readonly dryRun?: boolean;
};

type Outcome = { readonly outcome: Result<SourceRun, StepError>; readonly reader: CalendarReaderFake; readonly logger: LoggerFake };

const sync = async (files: FilesFake, run: Run): Promise<Outcome> => {
  const changed = run.changed ?? [];
  const reader = createCalendarReaderFake({
    changes: changed.map((one) => ({ id: one.id, removed: false })),
    deltaLink: 'https://graph/delta?token=next',
    events: Object.fromEntries(changed.map((one) => [one.id, one])),
    occurrences: run.occurrences ?? [],
    ...(run.failOccurrences === undefined ? {} : { failOccurrences: run.failOccurrences }),
  });
  const logger = createLoggerFake();
  const outcome = await createSyncCalendar({
    reader,
    files,
    clock: createClockFake(run.at ?? '2026-09-12T14:00:00Z'),
    logger,
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  })({ dryRun: run.dryRun ?? false, concurrency: 4, recordChanges: run.record });
  return { outcome, reader, logger };
};

const lines = (text: string | undefined): ReadonlyArray<unknown> =>
  (text ?? '')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));

// The series written and its agenda taken the day before, then a run with the occurrences of now:
// the rows of the second run.
const rowsAfter = async (before: ReadonlyArray<Occurrence>, now: ReadonlyArray<Occurrence>): Promise<ReadonlyArray<Change>> => {
  const files = createFilesFake();
  await sync(files, { changed: [event()], occurrences: before, at: '2026-09-11T14:00:00Z' });
  const seen = recorder(files);
  await sync(files, { occurrences: now, record: seen.record });
  return seen.rows;
};

const CHANGED = '2026-09-11T16:00:00Z';

describe('the agenda of the calendar', () => {
  it('a run writes one line for each occurrence from 7 days before the run to 14 days after it, each with the note of its series or of its event', async () => {
    const files = createFilesFake();
    const single = event({ id: 'a', subject: 'Offsite planning', kind: 'singleInstance', recurrence: '', start: '2026-09-15T07:00:00Z', end: '2026-09-15T08:00:00Z' });

    const { reader } = await sync(files, {
      changed: [event(), single],
      occurrences: [
        occurrence({
          id: 'a',
          seriesMasterId: undefined,
          subject: 'Offsite planning',
          start: '2026-09-15T07:00:00Z',
          end: '2026-09-15T08:00:00Z',
          response: 'organizer',
          sensitivity: 'private',
          showAs: 'free',
        }),
        occurrence(),
      ],
    });

    expect(reader.calls).toContain('occurrences:2026-09-05T14:00:00.000Z/2026-09-26T14:00:00.000Z');
    expect(lines(files.written.get(AGENDA))).toEqual([
      {
        event_id: 'occ-14',
        series_id: 's',
        start: '2026-09-14T09:00:00Z',
        end: '2026-09-14T10:00:00Z',
        subject: 'Weekly sync',
        my_response: 'accepted',
        cancelled: false,
        note: SERIES_NOTE,
        sensitivity: 'normal',
        show_as: 'busy',
      },
      {
        event_id: 'a',
        series_id: null,
        start: '2026-09-15T07:00:00Z',
        end: '2026-09-15T08:00:00Z',
        subject: 'Offsite planning',
        my_response: 'organizer',
        cancelled: false,
        note: 'Calendar/2026-09-15/Offsite planning.md',
        sensitivity: 'private',
        show_as: 'free',
      },
    ]);
  });

  it('an occurrence whose series has no note in the store has a null note', async () => {
    const files = createFilesFake();

    await sync(files, { occurrences: [occurrence({ seriesMasterId: 'elsewhere' })] });

    expect(lines(files.written.get(AGENDA))).toEqual([expect.objectContaining({ event_id: 'occ-14', series_id: 'elsewhere', note: null })]);
  });

  it('an occurrence whose time changed since the last agenda gives an updated row with time and the note of its series', async () => {
    const rows = await rowsAfter([occurrence()], [occurrence({ start: '2026-09-14T11:00:00Z', end: '2026-09-14T12:00:00Z', lastModified: CHANGED })]);

    expect(rows).toEqual([{ sourceKind: 'calendar', source: 'Calendar', key: 'occ-14', kind: 'updated', what: ['time'], who: 'unknown', when: CHANGED, path: SERIES_NOTE }]);
  });

  it('an occurrence that was cancelled gives an updated row with status', async () => {
    const rows = await rowsAfter([occurrence()], [occurrence({ cancelled: true, lastModified: CHANGED })]);

    expect(rows.map((row) => [row.key, row.kind, row.what])).toEqual([['occ-14', 'updated', ['status']]]);
  });

  it('an occurrence gone from a day the two agendas share gives a removed row', async () => {
    const rows = await rowsAfter([occurrence()], []);

    expect(rows).toEqual([{ sourceKind: 'calendar', source: 'Calendar', key: 'occ-14', kind: 'removed', what: [], who: 'unknown', path: SERIES_NOTE }]);
  });

  it('occurrences that come into the range or go out of it as the days pass give no row', async () => {
    const files = createFilesFake();
    await sync(files, { changed: [event()], occurrences: [occurrence({ id: 'occ-07', start: '2026-09-07T09:00:00Z', end: '2026-09-07T10:00:00Z' })], at: '2026-09-12T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, { occurrences: [occurrence({ id: 'occ-28', start: '2026-09-28T09:00:00Z', end: '2026-09-28T10:00:00Z' })], record: seen.record, at: '2026-09-15T14:00:00Z' });

    expect(seen.rows).toStrictEqual([]);
  });

  it('an occurrence that has an event row in the same run gives no second row', async () => {
    const single = event({ id: 'a', subject: 'Offsite planning', kind: 'singleInstance', recurrence: '', start: '2026-09-15T07:00:00Z', end: '2026-09-15T08:00:00Z' });
    const before = occurrence({ id: 'a', seriesMasterId: undefined, start: '2026-09-15T07:00:00Z', end: '2026-09-15T08:00:00Z' });
    const files = createFilesFake();
    await sync(files, { changed: [event(), single], occurrences: [before], at: '2026-09-11T14:00:00Z' });
    const seen = recorder(files);

    const moved = { start: '2026-09-15T09:00:00Z', end: '2026-09-15T10:00:00Z', lastModified: CHANGED };
    await sync(files, { changed: [{ ...single, ...moved }], occurrences: [{ ...before, ...moved }], record: seen.record });

    expect(seen.rows.map((row) => [row.key, row.kind, row.what])).toEqual([['a', 'updated', ['time']]]);
  });

  it('an agenda written before sensitivity and show_as gets both at the next run, and gives no row', async () => {
    const older = {
      event_id: 'occ-14',
      series_id: 's',
      start: '2026-09-14T09:00:00Z',
      end: '2026-09-14T10:00:00Z',
      subject: 'Weekly sync',
      my_response: 'accepted',
      cancelled: false,
      note: null,
    };
    const files = createFilesFake({
      texts: {
        [AGENDA]: `${JSON.stringify(older)}
`,
      },
    });
    const seen = recorder(files);

    await sync(files, { occurrences: [occurrence()], record: seen.record });

    expect(lines(files.written.get(AGENDA))).toEqual([{ ...older, sensitivity: 'normal', show_as: 'busy' }]);
    expect(seen.rows).toStrictEqual([]);
  });

  it('the first agenda gives no row', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, { occurrences: [occurrence()], record: seen.record });

    expect(seen.agendaAtRecord).toStrictEqual([]);
    expect(files.written.has(AGENDA)).toBe(true);
  });

  it('the rows of the agenda are on disk before the agenda changes, and a refused row keeps the earlier agenda', async () => {
    const files = createFilesFake();
    await sync(files, { changed: [event()], occurrences: [occurrence()], at: '2026-09-11T14:00:00Z' });
    const earlier = files.written.get(AGENDA);
    const refused: StepError = { step: 'recordChanges', cause: 'write-failed', message: 'the disk is full' };
    const seen = recorder(files, refused);

    const { outcome } = await sync(files, { occurrences: [occurrence({ cancelled: true })], record: seen.record });

    expect(seen.agendaAtRecord).toEqual([earlier]);
    expect(outcome).toEqual({ ok: false, error: refused });
    expect(files.written.get(AGENDA)).toBe(earlier);
  });

  it('a calendar view that will not read keeps the earlier agenda, and the report and the log name it', async () => {
    const files = createFilesFake();
    await sync(files, { changed: [event()], occurrences: [occurrence()], at: '2026-09-11T14:00:00Z' });
    const earlier = files.written.get(AGENDA);

    const { outcome, logger } = await sync(files, { failOccurrences: { kind: 'transient', message: 'Graph is busy' } });

    expect(outcome.ok && outcome.value.notes.failed).toEqual([{ path: '_agenda.jsonl', reason: 'Graph is busy' }]);
    expect(files.written.get(AGENDA)).toBe(earlier);
    expect(logger.calls).toContainEqual({ level: 'warn', event: 'agenda.unread', meta: { cause: 'transient' } });
  });

  it('an agenda that will not write keeps the events of the run, and the summary, the report and the log name it', async () => {
    const files = createFilesFake({ failWritesMatching: '_agenda.jsonl' });

    const { outcome, logger } = await sync(files, { changed: [event()], occurrences: [occurrence()] });

    expect(outcome.ok && outcome.value.summary.failed).toBe(1);
    expect(outcome.ok && outcome.value.notes.failed).toEqual([{ path: '_agenda.jsonl', reason: 'cannot write kb/Calendar/_agenda.jsonl' }]);
    expect(files.written.has('kb/Calendar/.sync-state.json')).toBe(true);
    expect(logger.calls).toContainEqual({ level: 'warn', event: 'agenda.failed', meta: { cause: 'write-failed' } });
  });

  it('a dry run writes no agenda', async () => {
    const files = createFilesFake();

    await sync(files, { occurrences: [occurrence()], dryRun: true });

    expect(files.written.has(AGENDA)).toBe(false);
  });
});
