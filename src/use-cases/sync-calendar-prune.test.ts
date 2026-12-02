import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { CalendarState } from '../domain/calendar-state.ts';
import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import type { Change } from '../domain/change-row.ts';
import { ok } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncCalendar } from './sync-calendar.ts';

const STATE_PATH = 'kb/Calendar/.sync-state.json';
const EXPIRED = { kind: 'permanent' as const, status: 410, message: 'SyncStateNotFound' };

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'kickoff',
  subject: 'Kickoff',
  kind: 'singleInstance',
  start: '2026-09-01T09:00:00Z',
  end: '2026-09-01T10:00:00Z',
  allDay: false,
  cancelled: false,
  organizer: undefined,
  attendees: [],
  location: '',
  joinUrl: '',
  webLink: '',
  recurrence: '',
  response: 'accepted',
  categories: [],
  hasAttachments: false,
  lastModified: '2026-08-20T10:00:00Z',
  body: '',
  ...over,
});

const retro = event({ id: 'retro', subject: 'Retro', kind: 'seriesMaster', start: '2026-01-05T09:00:00Z', end: '2026-01-05T09:15:00Z', seriesEnd: '2026-06-30' });

type Synced = { readonly rows: ReadonlyArray<Change>; readonly state: CalendarState };

// A run whose cursor Graph refused: the delta is read whole and names every event of the calendar.
const syncWhole = async (state: CalendarState, events: ReadonlyArray<CalendarEvent>, since?: string): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: serializeCalendarState(state) } });
  const rows: Change[] = [];
  const reader = createCalendarReaderFake({
    changes: events.map((one) => ({ id: one.id, removed: false })),
    deltaLink: 'cursor-2',
    events: Object.fromEntries(events.map((one) => [one.id, one])),
    failCursors: { 'cursor-1': EXPIRED },
  });
  const run = createSyncCalendar({
    reader,
    files,
    clock: createClockFake('2026-12-02T10:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  });
  await run({
    dryRun: false,
    concurrency: 1,
    ...(since === undefined ? {} : { since }),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, state: JSON.parse(files.written.get(STATE_PATH) ?? '{}') };
};

const prunedState = (extra: Partial<CalendarState> = {}): CalendarState => ({ ...emptyCalendarState(), deltaLink: 'cursor-1', prunedBefore: '2026-11-25', ...extra });

describe('a sync of the calendar after a prune', () => {
  it('a whole read does not bring back a pruned single event or a pruned series', async () => {
    const { rows, state } = await syncWhole(prunedState(), [event(), retro]);

    expect(rows).toHaveLength(0);
    expect(state.events).toEqual({});
  });

  it('an event that ends after the mark, and a series with no end, come back as added', async () => {
    const later = event({ id: 'review', subject: 'Review', start: '2026-11-30T09:00:00Z', end: '2026-11-30T10:00:00Z' });
    const standup = event({ id: 'standup', subject: 'Standup', kind: 'seriesMaster', start: '2026-01-05T09:00:00Z', end: '2026-01-05T09:15:00Z', seriesEnd: 'none' });
    const { rows } = await syncWhole(prunedState(), [later, standup]);

    expect(rows.map((row) => [row.key, row.kind])).toEqual([
      ['review', 'added'],
      ['standup', 'added'],
    ]);
  });

  it('each event written keeps its end and the end of its series beside its record', async () => {
    const { state } = await syncWhole(emptyCalendarState(), [event(), retro]);

    expect(state.ages).toEqual({ kickoff: { end: '2026-09-01T10:00:00Z' }, retro: { end: '2026-01-05T09:15:00Z', seriesEnd: '2026-06-30' } });
  });

  it('a run that reaches further back than the cursor, by a day given by hand, drops the mark and gets the old event again', async () => {
    const { rows, state } = await syncWhole(prunedState({ since: '2026-11-20' }), [event()], '2026-08-01');

    expect(rows.map((row) => row.kind)).toEqual(['added']);
    expect(state.prunedBefore).toBeUndefined();
  });
});
