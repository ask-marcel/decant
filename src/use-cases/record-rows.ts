import type { Change } from '../domain/change-row.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';

// The rows that wait for a state save, handed over in one call before it. No rows, or no change file
// for this run, is nothing to hand over.
export const recordRows = async (record: RecordChanges | undefined, rows: ReadonlyArray<Change>): Promise<Result<void, StepError>> =>
  rows.length === 0 || record === undefined ? ok(undefined) : record(rows);
