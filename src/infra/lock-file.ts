// The lock of a knowledge base is made with an exclusive create (flag `wx`), which the Bun file API
// does not have: the boundary carve-out of rule 20, as in `files-bun.ts`.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import type { LockFile, ProcessAlive } from '../use-cases/ports/lock-file.ts';

const codeOf = (error: unknown): string => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '');

const failed = (path: string, error: unknown): Result<never, FilesError> => err({ kind: 'write-failed', path, message: formatError(error) });

// The folder first, apart: a folder that is a file also answers EEXIST, which is no lock.
const exclusive = async (path: string, text: string): Promise<Result<'created' | 'exists', FilesError>> => {
  try {
    await writeFile(path, text, { flag: 'wx' });
    return ok('created');
  } catch (error) {
    return codeOf(error) === 'EEXIST' ? ok('exists') : failed(path, error);
  }
};

export const createLockFileAt = (path: string): LockFile => ({
  create: async (text) => {
    try {
      await mkdir(dirname(path), { recursive: true });
    } catch (error) {
      return failed(path, error);
    }
    return exclusive(path, text);
  },
  read: async () => {
    const file = Bun.file(path);
    return (await file.exists()) ? ok(await file.text()) : err({ kind: 'not-found', path, message: `no such file: ${path}` });
  },
  remove: async () => {
    try {
      await rm(path, { force: true });
      return ok(undefined);
    } catch (error) {
      return failed(path, error);
    }
  },
});

// Signal 0 asks the system whether the process is there and sends nothing. On Windows, Linux and
// macOS, ESRCH is the one answer for no such process; EPERM is a process of another user.
export const processAlive: ProcessAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) !== 'ESRCH';
  }
};
