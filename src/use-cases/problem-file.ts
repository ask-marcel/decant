import { RUNS_FOLDER, runFolderName } from '../domain/change-row.ts';
import { PROBLEM_FILE, problemLines } from '../domain/problem-row.ts';
import type { ProblemSource } from '../domain/problem-row.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

export type WriteProblemFileDeps = {
  readonly files: Pick<Files, 'writeText'>;
  readonly logger: Logger;
  readonly kbRoot: string;
};

// `startedAt` names the folder, the folder of the change file of the same run, so the same
// `--keep-runs` cleanup removes it. `ran` is what the sources reported, also of a run that stopped.
export type WriteProblemFileInput = { readonly startedAt: string; readonly dryRun: boolean; readonly ran: ReadonlyArray<ProblemSource> };

// Answers with the path of the file, or nothing when it wrote none.
export type WriteProblemFile = (input: WriteProblemFileInput) => Promise<string | undefined>;

// Written one time, at the end of the run: a killed run writes none. A run with no problem and a dry
// run write no file. A file that cannot be written is logged, and the run ends as it ran.
export const createWriteProblemFile =
  (deps: WriteProblemFileDeps): WriteProblemFile =>
  async ({ startedAt, dryRun, ran }) => {
    const lines = problemLines(startedAt, ran);
    if (dryRun || lines.length === 0) return undefined;
    const path = `${deps.kbRoot}/${RUNS_FOLDER}/${runFolderName(startedAt)}/${PROBLEM_FILE}`;
    const written = await deps.files.writeText(path, lines.map((line) => `${line}\n`).join(''));
    if (written.ok) return path;
    deps.logger.warn('problems.unwritten', { cause: written.error.kind });
    return undefined;
  };
