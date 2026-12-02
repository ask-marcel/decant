import type { Result } from '../../domain/result.ts';
import type { FilesError, RemoveFile } from './files.ts';

// One file under a folder: its size in bytes and the time it was last written.
export type DiskFile = { readonly path: string; readonly size: number; readonly modified: string };

// What a prune needs of the disk besides `Files`: delete one file, know its size, list every file under
// a folder (no link followed), and take away the folders that a delete left empty, up to a folder that
// stays. Each call stays inside the knowledge base.
export type PruneDisk = {
  readonly remove: RemoveFile;
  readonly sizeOf: (path: string) => Promise<number | undefined>;
  readonly tree: (folder: string) => Promise<Result<ReadonlyArray<DiskFile>, FilesError>>;
  readonly removeEmpty: (folder: string, upTo: string) => Promise<void>;
};
