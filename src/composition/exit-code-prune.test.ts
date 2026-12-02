import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { pruneExitCode } from './exit-code.ts';

describe('telling a script how a prune ended', () => {
  it('a prune that finished exits 0, one whose files did not all delete exits 3, and one that stopped exits 1', () => {
    expect(pruneExitCode(ok([{ stuck: 0 }, { stuck: 0 }]))).toBe(0);
    expect(pruneExitCode(ok([]))).toBe(0);
    expect(pruneExitCode(ok([{ stuck: 0 }, { stuck: 1 }]))).toBe(3);
    expect(pruneExitCode(err({ step: 'savePruneState', cause: 'write-failed', message: 'disk full' }))).toBe(1);
  });
});
