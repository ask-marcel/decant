import type { Change } from '../../domain/change-row.ts';
import type { Result } from '../../domain/result.ts';
import type { StepError } from './step-error.ts';

// Puts the rows of items a source wrote in the change file of the run, on disk, before the source
// saves the state that stops the next run from giving them again. Refused, the source stops there.
export type RecordChanges = (changes: ReadonlyArray<Change>) => Promise<Result<void, StepError>>;
