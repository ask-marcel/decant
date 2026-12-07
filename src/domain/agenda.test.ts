import { describe, expect, it } from 'bun:test';
import type { AgendaEntry, AgendaLine } from './agenda.ts';
import { agendaChanges, agendaEntries, agendaText, parseAgenda } from './agenda.ts';
import type { Occurrence } from './calendar-event.ts';
import { emptyCalendarState } from './calendar-state.ts';
import type { Change } from './change-row.ts';

const RANGE = { start: '2026-09-05T14:00:00.000Z', end: '2026-09-26T14:00:00.000Z' };

const line = (over: Partial<AgendaLine> = {}): AgendaLine => ({
  event_id: 'occ-14',
  series_id: 's',
  start: '2026-09-14T09:00:00Z',
  end: '2026-09-14T10:00:00Z',
  subject: 'Weekly sync',
  my_response: 'accepted',
  cancelled: false,
  note: 'Calendar/2026-09-07/Weekly sync.md',
  sensitivity: 'normal',
  show_as: 'busy',
  ...over,
});

const entry = (over: Partial<AgendaLine> = {}, lastModified = '2026-09-11T16:00:00Z'): AgendaEntry => ({ line: line(over), lastModified });

const changes = (previous: ReadonlyArray<AgendaLine>, current: ReadonlyArray<AgendaEntry>): ReadonlyArray<Change> =>
  agendaChanges({ previous, current, range: RANGE, given: new Set() });

const occurrence = (id: string, start: string): Occurrence => ({
  id,
  start,
  end: start,
  subject: 'Weekly sync',
  response: 'accepted',
  cancelled: false,
  lastModified: '',
  sensitivity: 'normal',
  showAs: 'busy',
});

describe('the lines of the agenda', () => {
  it('an earlier agenda gives back its lines, a value that is not text is empty, and a line that is not one is skipped', () => {
    const written = [
      JSON.stringify(line({ cancelled: true })),
      JSON.stringify({ event_id: 'b', series_id: 5, start: 7, cancelled: 'yes' }),
      'null',
      JSON.stringify({ event_id: 3 }),
      '{"event_id":"cut',
    ].join('\n');

    expect(parseAgenda(written)).toStrictEqual([
      line({ cancelled: true }),
      { event_id: 'b', series_id: null, start: '', end: '', subject: '', my_response: '', cancelled: false, note: null, sensitivity: null, show_as: null },
    ]);
  });

  it('a line written before sensitivity and show_as parses with null for both', () => {
    const older = JSON.stringify(line(), ['event_id', 'series_id', 'start', 'end', 'subject', 'my_response', 'cancelled', 'note']);

    expect(parseAgenda(older)).toStrictEqual([line({ sensitivity: null, show_as: null })]);
  });

  it('a line keeps its fields in their old order, with sensitivity and show_as last', () => {
    const written = agendaText(agendaEntries([occurrence('a', '2026-09-14T09:00:00Z')], emptyCalendarState(), 'kb'));

    expect(Object.keys(JSON.parse(written))).toStrictEqual(['event_id', 'series_id', 'start', 'end', 'subject', 'my_response', 'cancelled', 'note', 'sensitivity', 'show_as']);
  });

  it('the lines are in the order of their start, then of their id', () => {
    const occurrences = [occurrence('c', '2026-09-15T09:00:00Z'), occurrence('b', '2026-09-14T09:00:00Z'), occurrence('a', '2026-09-15T09:00:00Z')];

    expect(agendaEntries(occurrences, emptyCalendarState(), 'kb').map((one) => one.line.event_id)).toStrictEqual(['b', 'a', 'c']);
  });
});

describe('the rows of the agenda', () => {
  it('an occurrence with a new answer gives response, and one with a new subject gives content', () => {
    const rows = changes(
      [line({ event_id: 'a' }), line({ event_id: 'b' })],
      [entry({ event_id: 'a', my_response: 'declined' }), entry({ event_id: 'b', subject: 'Weekly sync, moved' })]
    );

    expect(rows.map((row) => [row.key, row.what])).toStrictEqual([
      ['a', ['response']],
      ['b', ['content']],
    ]);
  });

  it('an occurrence that did not change gives no row', () => {
    expect(changes([line()], [entry()])).toStrictEqual([]);
  });

  it('an occurrence that became private or free gives no row', () => {
    expect(changes([line()], [entry({ sensitivity: 'private', show_as: 'free' })])).toStrictEqual([]);
  });

  it('an occurrence gone from the first moment of the range gives a removed row, and one gone from the end of the range gives none', () => {
    const rows = changes([line({ event_id: 'first', start: RANGE.start }), line({ event_id: 'end', start: RANGE.end })], []);

    expect(rows.map((row) => [row.key, row.kind])).toStrictEqual([['first', 'removed']]);
  });

  it('the row of an occurrence with no note has no path, and one with no change time has no when', () => {
    expect(changes([line({ note: null })], [entry({ note: null, cancelled: true }, '')])).toStrictEqual([
      { sourceKind: 'calendar', source: 'Calendar', key: 'occ-14', who: 'unknown', kind: 'updated', what: ['status'] },
    ]);
  });
});
