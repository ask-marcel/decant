// A delete of one file needs `rm` and `realpath`, which the Bun file API does not have: the boundary
// carve-out of rule 20, as in `files-bun.ts`.
import { realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, relative } from 'node:path';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { FilesError, RemoveFile } from '../use-cases/ports/files.ts';

const realOf = async (path: string): Promise<string | undefined> => realpath(path).catch(() => undefined);

const outside = (path: string, kbRoot: string): Result<never, FilesError> => err({ kind: 'write-failed', path, message: `outside the knowledge base ${kbRoot}: ${path}` });

// Whether a folder, with each link in it followed, is the knowledge base or in it.
const within = (root: string, folder: string): boolean => {
  const way = relative(root, folder);
  return way === '' || (!way.startsWith('..') && !isAbsolute(way));
};

// The folder of the file is followed through each link to where it really is: a junction or a symlink
// in the knowledge base can point out of it, and a delete through it would delete a file outside. The
// file itself is not followed, so a link that is the file deletes the link only. A folder that is not
// there holds no file to delete.
export const createRemoveFileWithin =
  (kbRoot: string): RemoveFile =>
  async (path) => {
    const folder = await realOf(dirname(path));
    if (folder === undefined) return ok(undefined);
    const root = await realOf(kbRoot);
    if (root === undefined || !within(root, folder)) return outside(path, kbRoot);
    try {
      await rm(path, { force: true });
      return ok(undefined);
    } catch (error) {
      return err({ kind: 'write-failed', path, message: formatError(error) });
    }
  };
