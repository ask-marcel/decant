import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginKind } from '@stryker-mutator/api/plugin';
import { FILE_SCORES, fileScoresReporter, strykerPlugins, writeFileScores } from './stryker-file-scores.mjs';

const LONG_OUTPUT = 'bun test v1.4.5\n'.repeat(10_000);
const AT = { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } };

const report = {
  schemaVersion: '2',
  thresholds: { high: 95, low: 90 },
  files: {
    'src/domain/a.ts': {
      language: 'typescript',
      source: 'export const a = 1;',
      mutants: [
        { id: '1', mutatorName: 'BooleanLiteral', replacement: 'false', status: 'Killed', statusReason: LONG_OUTPUT, killedBy: ['0'], coveredBy: ['0'], location: AT },
        { id: '2', mutatorName: 'StringLiteral', replacement: '""', status: 'Survived', location: AT },
      ],
    },
    'src/use-cases/b.ts': {
      language: 'typescript',
      source: 'export const b = 2;',
      mutants: [{ id: '3', mutatorName: 'ArithmeticOperator', replacement: '-', status: 'Timeout', statusReason: LONG_OUTPUT, location: AT }],
    },
  },
};

describe('the file scores that the per-file mutation check reads', () => {
  it('keep only the status of each mutant of each file, and none of the test output', () => {
    const dir = mkdtempSync(join(tmpdir(), 'file-scores-'));
    try {
      const path = join(dir, 'reports', 'mutation', 'file-scores.json');
      writeFileScores(report, path);
      const text = readFileSync(path, 'utf8');

      expect(JSON.parse(text)).toStrictEqual({
        files: { 'src/domain/a.ts': { mutants: [{ status: 'Killed' }, { status: 'Survived' }] }, 'src/use-cases/b.ts': { mutants: [{ status: 'Timeout' }] } },
      });
      expect(text).not.toContain('bun test');
      expect(text.length).toBeLessThan(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('are written by a Stryker reporter named file-scores, to reports/mutation/file-scores.json, when the report is ready', () => {
    expect(FILE_SCORES).toBe('reports/mutation/file-scores.json');
    expect(strykerPlugins.map((plugin) => [plugin.kind, plugin.name, plugin.factory])).toStrictEqual([[PluginKind.Reporter, 'file-scores', fileScoresReporter]]);

    const dir = mkdtempSync(join(tmpdir(), 'file-scores-'));
    try {
      const path = join(dir, 'file-scores.json');
      fileScoresReporter(path).onMutationTestReportReady(report);

      expect(JSON.parse(readFileSync(path, 'utf8')).files['src/use-cases/b.ts']).toStrictEqual({ mutants: [{ status: 'Timeout' }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
