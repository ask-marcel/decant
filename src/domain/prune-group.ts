import type { Change } from './change-row.ts';
import { withoutGroupThread } from './group-state.ts';
import type { GroupState } from './group-state.ts';
import { relativeTo } from './index-page.ts';
import { filesOf, storesWithout } from './mail-state.ts';
import type { ThreadRecord } from './mail-state.ts';
import type { PruneUnit } from './prune-mail.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';
import { threadIdOf } from './thread-id.ts';

// Where a group inbox is: the knowledge base, the folder of the group, the name its rows go by, and
// the id of the group.
export type GroupPlace = { readonly kbRoot: string; readonly root: string; readonly source: string; readonly groupId: string };

// A group inbox has no flag and no draft, so a thread is aged by its last post. A thread owed another
// try is not settled, so it stays.
const factsOf = (state: GroupState, threadId: string, record: ThreadRecord, source: string): UnitFacts => {
  const key = keepKey('group', source, threadIdOf(threadId));
  if (state.retry[threadId] !== undefined) return { key, unknown: 'state not known' };
  return record.lastMessage.length > 0 ? { key, age: record.lastMessage } : { key };
};

// The row of a pruned thread, keyed as the rows of the sync are: by the thread id of the note.
const rowOf = (place: GroupPlace, threadId: string, note: string): Change => ({
  sourceKind: 'group',
  source: place.source,
  key: threadIdOf(threadId),
  kind: 'pruned',
  what: [],
  who: 'unknown',
  path: note,
  threadId: threadIdOf(threadId),
  groupId: place.groupId,
});

// Every thread of the group inbox as a unit: its note and the files of its folder.
export const groupUnits = (state: GroupState, place: GroupPlace): ReadonlyArray<PruneUnit> =>
  Object.entries(state.threads).map(([threadId, record]) => {
    const note = relativeTo(place.kbRoot, `${place.root}/${record.file}`);
    return {
      facts: factsOf(state, threadId, record, place.source),
      note,
      files: [`${place.root}/${record.file}`, ...filesOf(record)],
      row: rowOf(place, threadId, note),
      ageLabel: 'last post',
    };
  });

// The state without the pruned threads and the stored records of their files.
export const withoutGroupThreads = (state: GroupState, threadIds: ReadonlyArray<string>): GroupState =>
  Object.entries(state.threads)
    .filter(([threadId]) => threadIds.includes(threadId))
    .reduce((carried, [threadId, record]) => {
      const gone = withoutGroupThread(carried, threadId);
      return { ...gone, ...storesWithout(gone, filesOf(record)) };
    }, state);
