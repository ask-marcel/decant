import type { Occurrence } from './calendar-event.ts';
import type { CalendarState } from './calendar-state.ts';
import { relativeTo } from './index-page.ts';
import { compareText } from './utilities/compare-text.ts';

export const AGENDA_FILE = '_agenda.jsonl';

const DAY = 86_400_000;
const DAYS_BACK = 7;
const DAYS_FORWARD = 14;

export type AgendaRange = { readonly start: string; readonly end: string };

// From 7 days before the start of the run to 14 days after it.
export const agendaRange = (at: string): AgendaRange => {
  const now = Date.parse(at);
  return { start: new Date(now - DAYS_BACK * DAY).toISOString(), end: new Date(now + DAYS_FORWARD * DAY).toISOString() };
};

// One line of `_agenda.jsonl`, with the names it has in the file. `note` is relative to the knowledge
// base, and null when the store holds no note for the occurrence.
export type AgendaLine = {
  readonly event_id: string;
  readonly series_id: string | null;
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly my_response: string;
  readonly cancelled: boolean;
  readonly note: string | null;
};

// A line of this run, with the time of its last change for its row.
export type AgendaEntry = { readonly line: AgendaLine; readonly lastModified: string };

// The note of an exception or a single event is its own; the note of an occurrence is its series'.
const noteOf = (state: CalendarState, kbRoot: string, occurrence: Occurrence): string | null => {
  const own = state.events[occurrence.id];
  const record = own ?? (occurrence.seriesMasterId === undefined ? undefined : state.events[occurrence.seriesMasterId]);
  return record === undefined ? null : relativeTo(kbRoot, record.file);
};

const byStart = (left: AgendaEntry, right: AgendaEntry): number => compareText(left.line.start, right.line.start) || compareText(left.line.event_id, right.line.event_id);

export const agendaEntries = (occurrences: ReadonlyArray<Occurrence>, state: CalendarState, kbRoot: string): ReadonlyArray<AgendaEntry> =>
  occurrences
    .map((occurrence) => ({
      line: {
        event_id: occurrence.id,
        series_id: occurrence.seriesMasterId ?? null,
        start: occurrence.start,
        end: occurrence.end,
        subject: occurrence.subject,
        my_response: occurrence.response,
        cancelled: occurrence.cancelled,
        note: noteOf(state, kbRoot, occurrence),
      },
      lastModified: occurrence.lastModified,
    }))
    .toSorted(byStart);

export const agendaText = (entries: ReadonlyArray<AgendaEntry>): string => entries.map((entry) => `${JSON.stringify(entry.line)}\n`).join('');
