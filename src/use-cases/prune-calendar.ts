import { AGENDA_FILE, agendaText, parseAgenda } from '../domain/agenda.ts';
import type { CalendarState } from '../domain/calendar-state.ts';
import { CALENDAR_NAME, parseCalendarState, serializeCalendarState, withoutEvent } from '../domain/calendar-state.ts';
import { calendarUnits } from '../domain/prune-calendar.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { withPruneMark, withoutAge } from '../domain/prune-mark.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import { CALENDAR_STATE_FILE, calendarRoot } from './sync-calendar.ts';

const withoutEvents = (state: CalendarState, pruned: ReadonlyArray<PruneUnit>): CalendarState =>
  pruned.reduce((carried, unit) => withoutAge(withoutEvent(carried, unit.row.key), unit.row.key), state);

// The agenda lists occurrences of the calendar, not notes of the store: the line of a pruned event
// stays, with no note, as a sync writes an occurrence whose note the store does not hold.
const agendaWithout = async (deps: SourcePruneDeps, pruned: ReadonlyArray<PruneUnit>): Promise<void> => {
  const path = `${calendarRoot(deps.kbRoot)}/${AGENDA_FILE}`;
  const text = await deps.files.readText(path);
  const gone = new Set(pruned.map((unit) => unit.note));
  const lines = text.ok ? parseAgenda(text.value) : [];
  if (!lines.some((line) => line.note !== null && gone.has(line.note))) return;
  const entries = lines.map((line) => ({ line: { ...line, note: line.note !== null && gone.has(line.note) ? null : line.note }, lastModified: '' }));
  const written = await deps.files.writeText(path, agendaText(entries));
  if (!written.ok) deps.logger.warn('agenda.failed', { cause: written.error.kind });
};

// The calendar, when the knowledge base holds one.
export const calendarPrunes = async (deps: SourcePruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = calendarRoot(deps.kbRoot);
  const path = `${root}/${CALENDAR_STATE_FILE}`;
  const loaded = await readState(deps, path, parseCalendarState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: CALENDAR_NAME,
      root,
      units: calendarUnits(loaded, deps.kbRoot),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.events).some((record) => record.file === file || record.outputs.includes(file)),
      extra: () => [],
      commit: async (pruned, owed) => {
        current = withPruneMark(withoutEvents(current, pruned), limit, owed);
        return saveState(deps.files, path, serializeCalendarState(current));
      },
      indexes: async (pruned) => agendaWithout(deps, pruned),
    },
  ];
};
