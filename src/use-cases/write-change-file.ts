import { CHANGE_FILE, RUNS_FOLDER, changeLine, expiredRunFolders, runFolderName } from '../domain/change-row.ts';
import type { Files, RemoveFolder } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { SourceRun } from './sync-site.ts';

export type WriteChangeFileDeps = {
  readonly files: Pick<Files, 'writeText' | 'listDirectoryNames'>;
  readonly removeFolder: RemoveFolder;
  readonly logger: Logger;
  readonly kbRoot: string;
};

export type WriteChangeFileInput = {
  // The start of the run: the folder name of the file and the `run` field of each row.
  readonly startedAt: string;
  // What the run got through, also when it stopped, so the rows of each source that wrote are kept.
  readonly ran: ReadonlyArray<SourceRun>;
  readonly dryRun: boolean;
  // The run folders started more than this many days before this run are deleted.
  readonly keepDays: number;
};

// Answers with the path of the file it wrote, or nothing when it wrote none.
export type WriteChangeFile = (input: WriteChangeFileInput) => Promise<string | undefined>;

const writeRows = async (deps: WriteChangeFileDeps, input: WriteChangeFileInput): Promise<string | undefined> => {
  const lines = input.ran.flatMap((run) => (run.changes ?? []).map((change) => changeLine(input.startedAt, change)));
  if (lines.length === 0) return undefined;
  const path = `${deps.kbRoot}/${RUNS_FOLDER}/${runFolderName(input.startedAt)}/${CHANGE_FILE}`;
  const written = await deps.files.writeText(path, `${lines.join('\n')}\n`);
  if (written.ok) return path;
  deps.logger.warn('changes.unwritten', { cause: written.error.kind });
  return undefined;
};

// A folder that will not go is logged and tried again by the next run.
const removeExpired = async (deps: WriteChangeFileDeps, input: WriteChangeFileInput): Promise<void> => {
  const root = `${deps.kbRoot}/${RUNS_FOLDER}`;
  const names = await deps.files.listDirectoryNames(root);
  if (!names.ok) return;
  for (const name of expiredRunFolders(names.value, input.startedAt, input.keepDays)) {
    const removed = await deps.removeFolder(`${root}/${name}`);
    if (!removed.ok) deps.logger.warn('runs.unremoved', { folder: name, cause: removed.error.kind });
  }
};

// A dry run changes nothing, so it writes no file and deletes nothing.
export const createWriteChangeFile =
  (deps: WriteChangeFileDeps): WriteChangeFile =>
  async (input) => {
    if (input.dryRun) return undefined;
    const path = await writeRows(deps, input);
    await removeExpired(deps, input);
    return path;
  };
