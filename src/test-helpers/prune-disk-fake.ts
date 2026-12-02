import { err, ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { FilesFake } from './files-fake.ts';
import type { DiskFile, PruneDisk } from '../use-cases/ports/prune-disk.ts';

// The disk of a prune over a files fake: a file is a text or bytes entry of the fake, its size is the
// length of what it holds unless `sizes` gives one, and its time is `modified` or a fixed day. `busy`
// names the files that will not delete, as a file another program holds open on Windows.
export type PruneDiskFake = PruneDisk & { readonly removed: string[]; readonly emptied: Array<{ readonly folder: string; readonly upTo: string }> };

export type PruneDiskFakeSeed = {
  readonly sizes?: Readonly<Record<string, number>>;
  readonly modified?: Readonly<Record<string, string>>;
  readonly busy?: ReadonlyArray<string>;
};

const FIXED_TIME = '2026-01-01T00:00:00Z';

export const createPruneDiskFake = (files: FilesFake, seed: PruneDiskFakeSeed = {}): PruneDiskFake => {
  const removed: string[] = [];
  const emptied: Array<{ folder: string; upTo: string }> = [];
  const sizeOf = (path: string): number | undefined => {
    const given = seed.sizes?.[path];
    if (given !== undefined) return given;
    const text = files.written.get(path);
    if (text !== undefined) return new TextEncoder().encode(text).length;
    return files.binary.get(path)?.length;
  };
  return {
    removed,
    emptied,
    remove: async (path) => {
      if (seed.busy?.includes(path) === true) return err({ kind: 'write-failed', path, message: 'EBUSY: resource busy or locked' });
      if (files.written.delete(path) || files.binary.delete(path)) removed.push(path);
      return ok(undefined);
    },
    sizeOf: async (path) => sizeOf(path),
    tree: async (folder) => {
      const paths = [...files.written.keys(), ...files.binary.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(compareText);
      return ok(paths.map((path): DiskFile => ({ path, size: sizeOf(path) ?? 0, modified: seed.modified?.[path] ?? FIXED_TIME })));
    },
    removeEmpty: async (folder, upTo) => {
      emptied.push({ folder, upTo });
    },
  };
};
