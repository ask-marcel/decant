import type { Result } from '../../domain/result.ts';
import type { FilesError } from './files.ts';

// The one lock file of a knowledge base. `create` makes it only when no file is there, in one step,
// so two processes cannot both make it, and makes its folder first: a first run has no folder yet.
export type LockFile = {
  readonly create: (text: string) => Promise<Result<'created' | 'exists', FilesError>>;
  readonly read: () => Promise<Result<string, FilesError>>;
  readonly remove: () => Promise<Result<void, FilesError>>;
};

// Whether a process with this id runs now. When the system cannot tell, the answer is yes.
export type ProcessAlive = (pid: number) => boolean;
