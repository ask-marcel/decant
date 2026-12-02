import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from './calendar-event.ts';
import { emptyCalendarState } from './calendar-state.ts';
import type { EventRecord } from './calendar-state.ts';
import { emptyMailboxState } from './mail-state.ts';
import type { ThreadRecord } from './mail-state.ts';
import type { MessageRecord } from './message-record.ts';
import type { PlanTask } from './planner.ts';
import { calendarUnits, eventAge, eventAgeMoment } from './prune-calendar.ts';
import { mailUnits, withoutThreads } from './prune-mail.ts';
import { agesOf, planAge, planUnits, prunedPlanTask, prunedTodo, todoAge, todoUnits, withoutLinesTo } from './prune-tasks.ts';
import type { TodoTask } from './todo-task.ts';

const message = (id: string, marks: Partial<MessageRecord> = {}): MessageRecord => ({
  id,
  received: '2026-10-01T09:00:00Z',
  subject: 'Budget',
  to: [],
  cc: [],
  folder: 'Inbox',
  folderId: 'inbox',
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  draft: false,
  internetMessageId: '',
  preview: '',
  attachments: [],
  linked: [],
  ...marks,
});

describe('the units of the mailbox', () => {
  const thread = (messages: ReadonlyArray<MessageRecord>, lastMessage = '2026-10-01T09:00:00Z'): ThreadRecord => ({
    folder: 'f',
    conversationIds: ['c'],
    file: 'threads/f/note.md',
    messageIds: messages.map((one) => one.id),
    lastMessage,
    attachments: [],
    inlineImages: [],
    messages,
  });

  it('one flag, one draft or one mail in a keep folder among the mails of a thread keeps it live', () => {
    const state = {
      ...emptyMailboxState(),
      threads: {
        flag: thread([message('1'), message('2', { flag: 'flagged' })]),
        draft: thread([message('3'), message('4', { draft: true })]),
        kept: thread([message('5'), message('6', { folder: 'Projects' })]),
        none: thread([message('7'), message('8')]),
        empty: thread([message('9')], ''),
      },
    };

    expect(mailUnits(state, 'kb/Mailbox', ['projects']).map((unit) => [unit.row.key, unit.facts.live, unit.facts.age])).toEqual([
      ['flag', 'open follow-up flag', '2026-10-01T09:00:00Z'],
      ['draft', 'unsent draft', '2026-10-01T09:00:00Z'],
      ['kept', 'in keep folder projects', '2026-10-01T09:00:00Z'],
      ['none', undefined, '2026-10-01T09:00:00Z'],
      ['empty', undefined, undefined],
    ]);
  });

  it('a thread taken out leaves the others and their conversations', () => {
    const state = {
      ...emptyMailboxState(),
      threads: { a: thread([message('1')]), b: thread([message('2')]) },
      conversations: { ca: { threadId: 'a', root: 'r' }, cb: { threadId: 'b', root: 's' } },
    };
    const left = withoutThreads(state, ['a', 'absent']);

    expect(Object.keys(left.threads)).toStrictEqual(['b']);
    expect(Object.keys(left.conversations)).toStrictEqual(['cb']);
  });
});

describe('the units of the calendar', () => {
  const record = (marks?: EventRecord['marks'], series?: EventRecord['series']): EventRecord => ({
    file: 'kb/Calendar/2026-09-01/Call.md',
    lastModified: '2026-01-05T08:00:00Z',
    subject: 'Call',
    outputs: ['kb/Calendar/2026-09-01/Call.md', 'kb/Calendar/2026-09-01/Call/agenda.docx.md'],
    ...(marks === undefined ? {} : { marks }),
    ...(series === undefined ? {} : { series }),
  });

  it('each event gives its note, all its files once, its pruned row, and its age', () => {
    const state = { ...emptyCalendarState(), events: { a: record() }, ages: { a: { end: '2026-09-01T10:00:00Z' } } };

    expect(calendarUnits(state, 'kb')).toStrictEqual([
      {
        facts: { key: 'calendar\tCalendar\ta', age: '2026-09-01T10:00:00Z' },
        note: 'Calendar/2026-09-01/Call.md',
        files: ['kb/Calendar/2026-09-01/Call.md', 'kb/Calendar/2026-09-01/Call/agenda.docx.md'],
        row: { sourceKind: 'calendar', source: 'Calendar', key: 'a', kind: 'pruned', what: [], who: 'unknown', path: 'Calendar/2026-09-01/Call.md' },
        ageLabel: 'ended',
      },
    ]);
  });

  it('a series is aged by the day after its last day, and stays when it has no end, a count, or a day that does not read', () => {
    const facts = (seriesEnd: string): unknown =>
      calendarUnits({ ...emptyCalendarState(), events: { s: record(undefined, { exceptions: [] }) }, ages: { s: { seriesEnd } } }, 'kb')[0]?.facts;

    expect(facts('2026-06-30')).toEqual({ key: 'calendar\tCalendar\ts', age: '2026-07-01' });
    expect(facts('none')).toEqual({ key: 'calendar\tCalendar\ts', live: 'the series has no end', activity: '2026-01-05T08:00:00Z' });
    expect(facts('numbered')).toEqual({ key: 'calendar\tCalendar\ts', unknown: 'date not known' });
  });

  it('an event with no age kept is aged by the end its marks compare, and stays when the marks have no time or no end', () => {
    const facts = (marks: EventRecord['marks']): unknown => calendarUnits({ ...emptyCalendarState(), events: { e: record(marks) } }, 'kb')[0]?.facts;

    expect(facts({ time: '2026-09-01T09:00:00Z 2026-09-01T09:30:00Z false' })).toEqual({ key: 'calendar\tCalendar\te', age: '2026-09-01T09:30:00Z' });
    expect(facts({ status: '' })).toEqual({ key: 'calendar\tCalendar\te', unknown: 'date not known' });
    expect(facts({ time: '2026-09-01T09:00:00Z  false' })).toEqual({ key: 'calendar\tCalendar\te', unknown: 'date not known' });
  });

  it('a fetched event is aged like a kept one, and a series with no end is live', () => {
    const event = { end: '2026-09-01T10:00:00Z' } as Pick<CalendarEvent, 'end' | 'seriesEnd'>;

    expect(eventAge({ ...event, seriesEnd: 'none' } as CalendarEvent)).toEqual({ end: '2026-09-01T10:00:00Z', seriesEnd: 'none' });
    expect(eventAgeMoment(event as CalendarEvent)).toEqual({ live: false, age: '2026-09-01T10:00:00Z' });
    expect(eventAgeMoment({ ...event, seriesEnd: '2026-06-30' } as CalendarEvent)).toEqual({ live: false, age: '2026-07-01' });
    expect(eventAgeMoment({ ...event, seriesEnd: 'none' } as CalendarEvent)).toEqual({ live: true });
  });
});

describe('the units of To Do and Planner', () => {
  const where = { sourceKind: 'todo' as const, source: 'My Tasks', kbRoot: 'kb' };
  const done = { file: 'kb/To Do/My Tasks/undated/Send.md', lastModified: '2025-11-02T08:00:00Z', marks: { status: 'completed' } };

  it('each task gives its note, its one file, its pruned row, and the day it was completed', () => {
    expect(todoUnits(where, { t: done }, { t: { completed: '2026-10-01' } })).toStrictEqual([
      {
        facts: { key: 'todo\tMy Tasks\tt', age: '2026-10-01' },
        note: 'To Do/My Tasks/undated/Send.md',
        files: ['kb/To Do/My Tasks/undated/Send.md'],
        row: { sourceKind: 'todo', source: 'My Tasks', key: 't', kind: 'pruned', what: [], who: 'unknown', path: 'To Do/My Tasks/undated/Send.md' },
        ageLabel: 'completed',
      },
    ]);
  });

  it('a Planner task is done at 100 percent, open below it, and not known with no marks', () => {
    const plan = { ...where, sourceKind: 'plan' as const };
    const units = planUnits(
      plan,
      { d: { ...done, marks: { status: '100' } }, o: { ...done, marks: { status: '50' } }, n: { file: done.file } },
      { d: { completed: '2026-10-01' } }
    );

    expect(units.map((unit) => unit.facts)).toEqual([
      { key: 'plan\tMy Tasks\td', age: '2026-10-01' },
      { key: 'plan\tMy Tasks\to', live: 'not completed', activity: '2025-11-02T08:00:00Z' },
      { key: 'plan\tMy Tasks\tn', unknown: 'state not known' },
    ]);
  });

  it('keeps the ages of the listed tasks in the order of their ids', () => {
    const todo = (id: string, completed: string, repeats?: true): TodoTask => ({ id, completed, ...(repeats === undefined ? {} : { repeats }) }) as TodoTask;
    const ages = agesOf([todo('z', '2026-10-01'), todo('a', '', true)], todoAge);

    expect(Object.keys(ages)).toStrictEqual(['a', 'z']);
    expect(ages).toEqual({ a: { repeats: true }, z: { completed: '2026-10-01' } });
    expect(planAge({ completed: '' } as PlanTask)).toStrictEqual({});
  });

  it('a listed task is live while it is open or repeats, and is aged by the day it was completed', () => {
    expect(prunedTodo({ status: 'notStarted', completed: '' } as TodoTask)).toEqual({ live: true, age: '' });
    expect(prunedTodo({ status: 'completed', completed: '2026-10-01', repeats: true } as TodoTask)).toEqual({ live: true, age: '2026-10-01' });
    expect(prunedTodo({ status: 'completed', completed: '2026-10-01' } as TodoTask)).toEqual({ live: false, age: '2026-10-01' });
    expect(prunedPlanTask({ percentComplete: 50, completed: '' } as PlanTask)).toEqual({ live: true, age: '' });
    expect(prunedPlanTask({ percentComplete: 100, completed: '2026-10-01' } as PlanTask)).toEqual({ live: false, age: '2026-10-01' });
  });

  it('a page loses each line that links to one of the pruned notes, and keeps a line that links to another', () => {
    const page = '- [Send](undated/Send.md)\n- [Book](<undated/Book hall.md>)\n- [Plan](undated/Plan.md)';

    expect(withoutLinesTo(page, ['undated/Send.md', 'undated/Book hall.md'])).toBe('- [Plan](undated/Plan.md)');
  });
});
