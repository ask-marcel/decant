// A Stryker reporter that writes the status of each mutant of each file, and nothing else, for
// scripts/check-mutation-files.ts. Stryker's own json reporter also keeps the test output of each
// mutant. On the Linux CI runner, a pull request of some 4,400 mutants made that report too long
// for one JSON.stringify (RangeError: Invalid string length), so the check found no report. Here
// the report is still in memory, so the scores need no long string. Plain JavaScript, because
// Stryker loads its plugins in Node.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PluginKind, declareFactoryPlugin } from '@stryker-mutator/api/plugin';

export const FILE_SCORES = 'reports/mutation/file-scores.json';

/**
 * @param {{ readonly files: Readonly<Record<string, { readonly mutants: ReadonlyArray<{ readonly status: string }> }>> }} report
 * @param {string} path
 * @returns {void}
 */
export const writeFileScores = (report, path) => {
  const files = Object.fromEntries(Object.entries(report.files).map(([file, { mutants }]) => [file, { mutants: mutants.map(({ status }) => ({ status })) }]));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ files }));
};

// Stryker injects no argument into a factory that names no tokens, so a run writes FILE_SCORES.
/**
 * @param {string} [path]
 * @returns {{ readonly onMutationTestReportReady: (report: Parameters<typeof writeFileScores>[0]) => void }}
 */
export const fileScoresReporter = (path = FILE_SCORES) => ({
  /** @param {Parameters<typeof writeFileScores>[0]} report */
  onMutationTestReportReady: (report) => writeFileScores(report, path),
});

export const strykerPlugins = [declareFactoryPlugin(PluginKind.Reporter, 'file-scores', fileScoresReporter)];
