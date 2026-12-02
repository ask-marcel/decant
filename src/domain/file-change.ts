import type { Change } from './change-row.ts';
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
};

// The row of a file a run converted. A file with no note, left out for its kind or its size, gives
// none, and so does a file converted again at the same version and place.
export const fileChange = (input: FileWritten): Change | undefined => {
  const after = noteOf(input.outputs);
  if (after === undefined) return undefined;
  const before = input.before === undefined ? undefined : noteOf(input.before.outputs);
  return writtenChange({
    item: input.item,
    before: input.before === undefined || before === undefined ? undefined : { file: before, version: recordedVersion(input.before, input.file) },
    after: { file: after, version: versionOf(input.file) },
    ...(input.file.lastModified === '' ? {} : { when: input.file.lastModified }),
    archived: before === undefined ? undefined : input.archived(before),
  });
};

// The row of a file gone from its library, when it had a note.
export const fileGone = (item: ItemOf, outputs: ReadonlyArray<string>, archived: (path: string) => string | undefined): Change | undefined => {
  const note = noteOf(outputs);
  return note === undefined ? undefined : removedChange(item, note, archived(note));
};
