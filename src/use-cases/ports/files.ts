import type { Result } from '../../domain/result.ts';

export type FilesError =
  | { readonly kind: 'not-found'; readonly path: string; readonly message: string }
  | { readonly kind: 'read-failed'; readonly path: string; readonly message: string }
  | { readonly kind: 'write-failed'; readonly path: string; readonly message: string };

export type Files = {
  readonly readText: (path: string) => Promise<Result<string, FilesError>>;
  readonly readBytes: (path: string) => Promise<Result<Uint8Array, FilesError>>;
  readonly listDirectoryNames: (path: string) => Promise<Result<ReadonlyArray<string>, FilesError>>;
  readonly writeText: (path: string, content: string) => Promise<Result<void, FilesError>>;
  readonly writeBytes: (path: string, bytes: Uint8Array) => Promise<Result<void, FilesError>>;
  // Refuses when a file is already at `to`, and takes away the folders it leaves empty.
  readonly move: (from: string, to: string) => Promise<Result<void, FilesError>>;
  readonly exists: (path: string) => Promise<Result<boolean, FilesError>>;
};

// Deletes a folder and all it holds. A folder that is not there is no error. Kept out of `Files`, so
// only a use case that deletes on purpose gets it.
export type RemoveFolder = (path: string) => Promise<Result<void, FilesError>>;

// Deletes one file. A file that is not there is no error. Kept out of `Files`, so only a use case that
// deletes on purpose gets it, and only through the guard that keeps it inside the knowledge base.
export type RemoveFile = (path: string) => Promise<Result<void, FilesError>>;

// Adds text at the end of a file, and makes the file and its folder when they are not there. Kept out
// of `Files` for the same reason: only the change log appends.
export type AppendText = (path: string, text: string) => Promise<Result<void, FilesError>>;
