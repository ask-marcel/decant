import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import { emptyCalendarState, serializeCalendarState, withCursor, withEvent } from '../domain/calendar-state.ts';
import type { Change } from '../domain/change-row.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';

const STATE_PATH = 'kb/Calendar/.sync-state.json';
const NOTE = 'Calendar/2026-09-12/Offsite planning.md';

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'a',
  subject: 'Offsite planning',
  kind: 'singleInstance',
  start: '2026-09-12T07:00:00Z',
  end: '2026-09-12T08:00:00Z',
  allDay: false,
  cancelled: false,
  organizer: { name: 'Jane Doe', address: 'jane@example.com' },
  attendees: [{ name: 'Sam Lee', address: 'sam@example.com', response: 'accepted', required: true }],
  location: '',
  joinUrl: '',
  webLink: 'https://outlook.office365.com/owa/?itemid=a',
  recurrence: '',
  response: 'notResponded',
  categories: [],
  hasAttachments: false,
  lastModified: '2026-09-01T10:00:00Z',
  body: '<p>Agenda</p>',
  ...over,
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

// One run of the calendar: the delta names the changed events and the removed ids.
type Delta = { readonly changed: ReadonlyArray<CalendarEvent>; readonly removed?: ReadonlyArray<string> };

const sync = async (
  files: FilesFake,
  delta: Delta,
  options: {
    readonly record?: RecordChanges;
    readonly at?: string;
    readonly reader?: CalendarReaderFake;
    readonly events?: ReadonlyArray<CalendarEvent>;
    readonly dryRun?: boolean;
  } = {}
): Promise<Result<SourceRun, StepError>> =>
  createSyncCalendar({
    reader:
      options.reader ??
      createCalendarReaderFake({
        changes: [...delta.changed.map((one) => ({ id: one.id, removed: false })), ...(delta.removed ?? []).map((id) => ({ id, removed: true }))],
        deltaLink: 'https://graph/delta?token=next',
        events: Object.fromEntries([...(options.events ?? []), ...delta.changed].map((one) => [one.id, one])),
      }),
    files,
    clock: createClockFake(options.at ?? '2026-09-12T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  })({ dryRun: options.dryRun ?? false, concurrency: 4, recordChanges: options.record });

// The calendar synced once the day before, then again with what the delta names now: the rows of
// the second run.
const rowsAfter = async (before: Delta, now: Delta): Promise<ReadonlyArray<Change>> => {
  const files = createFilesFake();
  await sync(files, before, { at: '2026-09-11T14:00:00Z' });
  const seen = recorder(files);
  await sync(files, now, { record: seen.record });
  return seen.rows;
};

const CHANGED = '2026-09-11T16:00:00Z';

describe('the change rows of the calendar', () => {
  it('an event new in the calendar gives an added row with its id, its note and the time of its last change, and its note names the event', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, { changed: [event()] }, { record: seen.record });

    expect(seen.rows).toEqual([{ sourceKind: 'calendar', source: 'Calendar', key: 'a', kind: 'added', what: [], who: 'unknown', when: '2026-09-01T10:00:00Z', path: NOTE }]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('event_id: a\nsynced_at');
  });

  it('an event moved to a different day gives an updated row with time, the path it had and its earlier note in the archive', async () => {
    const rows = await rowsAfter({ changed: [event()] }, { changed: [event({ start: '2026-09-14T07:00:00Z', end: '2026-09-14T08:00:00Z', lastModified: CHANGED })] });

    expect(rows).toEqual([
      {
        sourceKind: 'calendar',
        source: 'Calendar',
        key: 'a',
        kind: 'updated',
        what: ['time'],
        who: 'unknown',
        when: CHANGED,
        path: 'Calendar/2026-09-14/Offsite planning.md',
        previousPath: NOTE,
        archivePath: `_archive/2026-09-12/${NOTE}`,
      },
    ]);
  });

  it('a cancelled event gives an updated row with status', async () => {
    const rows = await rowsAfter({ changed: [event()] }, { changed: [event({ cancelled: true, lastModified: CHANGED })] });

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['status']]]);
  });

  it('an event I answered gives an updated row with response', async () => {
    const rows = await rowsAfter({ changed: [event()] }, { changed: [event({ response: 'accepted', lastModified: CHANGED })] });

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['response']]]);
  });

  it('an event whose text changed gives an updated row with content', async () => {
    const rows = await rowsAfter({ changed: [event()] }, { changed: [event({ body: '<p>New agenda</p>', lastModified: CHANGED })] });

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['content']]]);
  });

  it('an event deleted from the calendar gives a removed row with the note it had and where that note went in the archive', async () => {
    const rows = await rowsAfter({ changed: [event()] }, { changed: [], removed: ['a'] });

    expect(rows).toEqual([
      { sourceKind: 'calendar', source: 'Calendar', key: 'a', kind: 'removed', what: [], who: 'unknown', path: NOTE, archivePath: `_archive/2026-09-12/${NOTE}` },
    ]);
  });

  it('a series whose note is written again only to link a new exception gives no row, and the exception gives its own', async () => {
    const series = event({ id: 's', subject: 'Weekly sync', kind: 'seriesMaster', recurrence: 'every week on Monday' });
    const exception = event({ id: 'x', subject: 'Weekly sync', kind: 'exception', seriesMasterId: 's', start: '2026-09-14T09:00:00Z', end: '2026-09-14T10:00:00Z' });

    const rows = await rowsAfter({ changed: [series] }, { changed: [exception] });

    expect(rows.map((row) => [row.key, row.kind])).toEqual([['x', 'added']]);
  });

  it('a run where the calendar did not change gives no row', async () => {
    const files = createFilesFake();
    await sync(files, { changed: [event()] }, { at: '2026-09-11T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, { changed: [] }, { record: seen.record });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });

  it('a dry run gives no row', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, { changed: [event()] }, { record: seen.record, dryRun: true });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });

  it('the row of an event is on disk before the state file holds the event', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, { changed: [event()] }, { record: seen.record });

    expect(seen.stateAtRecord).toEqual([undefined]);
    expect(files.written.get(STATE_PATH)).toContain(NOTE);
  });

  it('a row the change file refuses stops the calendar before its state holds the event, so the next run gives the row again', async () => {
    const files = createFilesFake();
    const refused: StepError = { step: 'recordChanges', cause: 'write-failed', message: 'the disk is full' };

    const outcome = await sync(files, { changed: [event()] }, { record: recorder(files, refused).record });

    expect(outcome).toEqual({ ok: false, error: refused });
    expect(files.written.has(STATE_PATH)).toBe(false);
  });

  it('a store written before the ids reads each event again one time, writes its ids in the note and gives no row, and the run after it reads nothing', async () => {
    const before = withCursor(
      withEvent(emptyCalendarState(), 'a', { file: `kb/${NOTE}`, lastModified: '2026-09-01T10:00:00Z', subject: 'Offsite planning', outputs: [`kb/${NOTE}`] }),
      'https://graph/delta?token=old'
    );
    const files = createFilesFake({ texts: { [STATE_PATH]: serializeCalendarState(before), [`kb/${NOTE}`]: '# Offsite planning\n' } });
    const seen = recorder(files);
    const first = createCalendarReaderFake({ changes: [], deltaLink: 'https://graph/delta?token=next', events: { a: event() } });
    const second = createCalendarReaderFake({ changes: [], deltaLink: 'https://graph/delta?token=next', events: { a: event() } });

    await sync(files, { changed: [] }, { record: seen.record, reader: first });
    await sync(files, { changed: [] }, { record: seen.record, reader: second, at: '2026-09-13T14:00:00Z' });

    expect(seen.rows).toStrictEqual([]);
    expect(first.calls).toContain('event:a');
    expect(second.calls.filter((call) => call.startsWith('event:'))).toStrictEqual([]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('event_id: a\n');
  });

  it('the note of a series and the note of its exception both name the series by the id of its master', async () => {
    const files = createFilesFake();
    const series = event({ id: 's', subject: 'Weekly sync', kind: 'seriesMaster', recurrence: 'every week on Monday' });
    const exception = event({ id: 'x', subject: 'Moved sync', kind: 'exception', seriesMasterId: 's', start: '2026-09-14T09:00:00Z', end: '2026-09-14T10:00:00Z' });

    await sync(files, { changed: [series, exception] });

    expect(files.written.get('kb/Calendar/2026-09-12/Weekly sync.md')).toContain('event_id: s\nseries_id: s\n');
    expect(files.written.get('kb/Calendar/2026-09-14/Moved sync.md')).toContain('event_id: x\nseries_id: s\n');
  });
});
