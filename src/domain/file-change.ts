import type { Change, ChangeWho } from './change-row.ts';
import { sameVersion, versionOf } from './drive-item.ts';
import type { DriveItem } from './drive-item.ts';
import { removedChange, writtenChange } from './item-change.ts';
import type { ItemOf } from './item-change.ts';
import type { ManifestEntry } from './worklist.ts';

// The note a reader opens for a file: the first markdown file its conversion wrote, else the first
// file. The same rule reads the record before and the conversion now, so a file written again at its
// place keeps its note.
export const noteOf = (outputs: ReadonlyArray<string>): string | undefined => outputs.find((output) => output.endsWith('.md')) ?? outputs[0];

// The version a record holds, given as the item's own when the two are one version: a record can
// keep the time of the change where the item now gives a cTag.
const recordedVersion = (before: ManifestEntry, file: DriveItem): string => {
  const held = { cTag: before.cTag, lastModified: before.modified ?? '' };
  return sameVersion(file, held) ? versionOf(file) : versionOf(held);
};

export type FileWritten = {
  readonly item: ItemOf;
  readonly file: DriveItem;
  readonly before: ManifestEntry | undefined;
  readonly outputs: ReadonlyArray<string>;
  // Where a file of the version before went under the archive, when it went there.
  readonly archived: (path: string) => string | undefined;
  // The addresses of the signed-in user, in lower case. Empty when decant knows none.
  readonly own: ReadonlySet<string>;
};

// Who wrote the version a row gives: the last modifier of the file, compared with my addresses. A
// move does not change the modifier, so it says nothing of who moved the file.
const whoOf = (input: FileWritten, change: Change): ChangeWho => {
  const address = input.file.modifiedByAddress?.toLowerCase();
  if (change.kind === 'moved' || address === undefined || input.own.size === 0) return 'unknown';
  return input.own.has(address) ? 'me' : 'other';
};

// The row of a file a run converted. A file with no note, left out for its kind or its size, gives
// none, and so does a file converted again at the same version and place.
export const fileChange = (input: FileWritten): Change | undefined => {
  const after = noteOf(input.outputs);
  if (after === undefined) return undefined;
  const before = input.before === undefined ? undefined : noteOf(input.before.outputs);
  const change = writtenChange({
    item: input.item,
    before: input.before === undefined || before === undefined ? undefined : { file: before, version: recordedVersion(input.before, input.file) },
    after: { file: after, version: versionOf(input.file) },
    ...(input.file.lastModified === '' ? {} : { when: input.file.lastModified }),
    archived: before === undefined ? undefined : input.archived(before),
  });
  return change === undefined ? undefined : { ...change, who: whoOf(input, change) };
};

// The row of a file gone from its library, when it had a note.
export const fileGone = (item: ItemOf, outputs: ReadonlyArray<string>, archived: (path: string) => string | undefined): Change | undefined => {
  const note = noteOf(outputs);
  return note === undefined ? undefined : removedChange(item, note, archived(note));
};
