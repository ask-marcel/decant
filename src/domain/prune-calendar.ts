import type { CalendarEvent } from './calendar-event.ts';
import type { CalendarState, EventRecord } from './calendar-state.ts';
import { CALENDAR_NAME } from './calendar-state.ts';
import { relativeTo } from './index-page.ts';
import type { PruneUnit } from './prune-mail.ts';
import type { ItemAge } from './prune-mark.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';

const DAY = 86_400_000;

// What a calendar state keeps of the age of an event when it writes it.
export const eventAge = (event: CalendarEvent): ItemAge => ({ end: event.end, ...(event.seriesEnd === undefined ? {} : { seriesEnd: event.seriesEnd }) });

// The day after the last day of a series: its last occurrence ends on that day at the latest.
const dayAfter = (day: string): string | undefined => {
  const at = Date.parse(day);
  return Number.isNaN(at) ? undefined : new Date(at + DAY).toISOString().slice(0, 10);
};

// The end of an event of no rule: kept with its age, or read from the times its marks compare. A record
// with no marks was written before decant knew whether it was a series, so it has no end decant trusts.
const endOf = (record: EventRecord, age: ItemAge | undefined): string | undefined => age?.end ?? record.marks?.['time']?.split(' ')[1];

const seriesFacts = (key: string, record: EventRecord, seriesEnd: string): UnitFacts => {
  if (seriesEnd === 'none') return { key, live: 'the series has no end', activity: record.lastModified };
  const after = seriesEnd === 'numbered' ? undefined : dayAfter(seriesEnd);
  return after === undefined ? { key, unknown: 'date not known' } : { key, age: after };
};

// A series master is aged by the end of its rule, an exception and a single event by their own end.
// An exception of a live series with an old end goes: the table of the specification ages it by its
// own end alone.
const factsOf = (id: string, record: EventRecord, age: ItemAge | undefined): UnitFacts => {
  const key = keepKey('calendar', CALENDAR_NAME, id);
  if (age?.seriesEnd !== undefined) return seriesFacts(key, record, age.seriesEnd);
  if (record.series?.exceptions !== undefined) return { key, unknown: 'date not known' };
  const end = endOf(record, age);
  return end === undefined || end.length === 0 ? { key, unknown: 'date not known' } : { key, age: end };
};

export const calendarUnits = (state: CalendarState, kbRoot: string): ReadonlyArray<PruneUnit> =>
  Object.entries(state.events).map(([id, record]) => ({
    facts: factsOf(id, record, state.ages?.[id]),
    note: relativeTo(kbRoot, record.file),
    files: record.outputs.includes(record.file) ? record.outputs : [record.file, ...record.outputs],
    row: { sourceKind: 'calendar', source: CALENDAR_NAME, key: id, kind: 'pruned', what: [], who: 'unknown', path: relativeTo(kbRoot, record.file) },
    ageLabel: 'ended',
  }));

// Whether an event that the state does not hold, read whole again, is one a prune deleted or would
// delete now: not a series with no end, a series with a count, or an event with no end.
export const eventAgeMoment = (event: CalendarEvent): { readonly age?: string; readonly live: boolean } => {
  if (event.seriesEnd === undefined) return event.end.length === 0 ? { live: false } : { age: event.end, live: false };
  if (event.seriesEnd === 'none') return { live: true };
  const after = event.seriesEnd === 'numbered' ? undefined : dayAfter(event.seriesEnd);
  return after === undefined ? { live: false } : { age: after, live: false };
};
