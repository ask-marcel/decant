import type { Occurrence } from './calendar-event.ts';
import { CALENDAR_NAME } from './calendar-state.ts';
import type { CalendarState } from './calendar-state.ts';
import type { Change, ChangeWhat } from './change-row.ts';
import { relativeTo } from './index-page.ts';
import { compareText } from './utilities/compare-text.ts';
import { parseJson } from './utilities/parse-json.ts';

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
// base, and null when the store holds no note for the occurrence. `sensitivity` and `show_as` come last,
// so a reader of the older lines finds each field where it was, and are null where Graph gave no value.
export type AgendaLine = {
  readonly event_id: string;
  readonly series_id: string | null;
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly my_response: string;
  readonly cancelled: boolean;
  readonly note: string | null;
  readonly sensitivity: string | null;
  readonly show_as: string | null;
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
        sensitivity: occurrence.sensitivity,
        show_as: occurrence.showAs,
      },
      lastModified: occurrence.lastModified,
    }))
    .toSorted(byStart);

export const agendaText = (entries: ReadonlyArray<AgendaEntry>): string => entries.map((entry) => `${JSON.stringify(entry.line)}\n`).join('');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const text = (raw: Record<string, unknown>, key: string): string => (typeof raw[key] === 'string' ? raw[key] : '');

const textOrNull = (raw: Record<string, unknown>, key: string): string | null => (typeof raw[key] === 'string' ? raw[key] : null);

const lineOf = (raw: unknown): ReadonlyArray<AgendaLine> => {
  if (!isRecord(raw) || typeof raw['event_id'] !== 'string') return [];
  return [
    {
      event_id: raw['event_id'],
      series_id: textOrNull(raw, 'series_id'),
      start: text(raw, 'start'),
      end: text(raw, 'end'),
      subject: text(raw, 'subject'),
      my_response: text(raw, 'my_response'),
      cancelled: raw['cancelled'] === true,
      note: textOrNull(raw, 'note'),
      sensitivity: textOrNull(raw, 'sensitivity'),
      show_as: textOrNull(raw, 'show_as'),
    },
  ];
};

// The lines of an earlier agenda. A line that is not one, for example the last line of a run that was
// killed while it wrote, is skipped.
export const parseAgenda = (written: string): ReadonlyArray<AgendaLine> =>
  written.split('\n').flatMap((line) => {
    const parsed = parseJson(line);
    return parsed.ok ? lineOf(parsed.value) : [];
  });

// What a row of an occurrence compares, under the `what` each value stands for.
const WATCHED: ReadonlyArray<readonly [ChangeWhat, (line: AgendaLine) => string]> = [
  ['time', (line) => `${line.start} ${line.end}`],
  ['status', (line) => String(line.cancelled)],
  ['response', (line) => line.my_response],
  ['content', (line) => line.subject],
];

export type AgendaChanges = {
  readonly previous: ReadonlyArray<AgendaLine>;
  readonly current: ReadonlyArray<AgendaEntry>;
  readonly range: AgendaRange;
  // The keys that already have a row in this run.
  readonly given: ReadonlySet<string>;
};

const inRange = (range: AgendaRange, start: string): boolean => Date.parse(start) >= Date.parse(range.start) && Date.parse(start) < Date.parse(range.end);

const rowOf = (line: AgendaLine): Pick<Change, 'sourceKind' | 'source' | 'key' | 'who' | 'path'> => ({
  sourceKind: 'calendar',
  source: CALENDAR_NAME,
  key: line.event_id,
  who: 'unknown',
  ...(line.note === null ? {} : { path: line.note }),
});

const changeOf = (before: AgendaLine, now: AgendaEntry | undefined, range: AgendaRange): ReadonlyArray<Change> => {
  if (now === undefined) return inRange(range, before.start) ? [{ ...rowOf(before), kind: 'removed', what: [] }] : [];
  const what = WATCHED.flatMap(([name, value]) => (value(before) === value(now.line) ? [] : [name]));
  if (what.length === 0) return [];
  return [{ ...rowOf(now.line), kind: 'updated', what, ...(now.lastModified.length === 0 ? {} : { when: now.lastModified }) }];
};

// The rows of the occurrences that the two agendas share: one that changed, and one that is gone from a
// time still in the range. An occurrence that came into the range or left it as time passed gives no
// row, and nor does one that already has a row in this run.
export const agendaChanges = (input: AgendaChanges): ReadonlyArray<Change> => {
  const now = new Map(input.current.map((entry) => [entry.line.event_id, entry] as const));
  return input.previous.filter((line) => !input.given.has(line.event_id)).flatMap((line) => changeOf(line, now.get(line.event_id), input.range));
};
