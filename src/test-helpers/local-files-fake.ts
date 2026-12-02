import { basename, dirname, relative } from 'node:path/posix';
import { err, ok } from '../domain/result.ts';
import type { LocalFiles, LocalFilesError } from '../use-cases/ports/local-files.ts';

export type LocalFilesSeed = {
  // The files of the disk by their path, with their size and the time they changed.
  readonly files?: Readonly<Record<string, { readonly size: number; readonly modified: string }>>;
  readonly folders?: ReadonlyArray<string>;
  readonly failWith?: LocalFilesError;
};

// Paths are full posix paths here. A path that is neither a file nor a folder of the seed is missing,
// as on a disk.
export const createLocalFilesFake = (seed: LocalFilesSeed = {}): LocalFiles => ({
  locate: (path, exportFolder) => {
    const from = relative(exportFolder, path);
    return { full: path, name: basename(path), folder: dirname(path), inExport: !from.startsWith('..') };
  },
  stat: async (path) => {
    if (seed.failWith) return err(seed.failWith);
    const file = seed.files?.[path];
    if (file !== undefined) return ok({ kind: 'file', ...file });
    return ok(seed.folders?.includes(path) === true ? { kind: 'folder' } : { kind: 'missing' });
  },
});
