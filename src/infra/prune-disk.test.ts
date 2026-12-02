import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ok } from '../domain/result.ts';
import { createPruneDisk } from './prune-disk.ts';
import { createRemoveFileWithin } from './remove-file.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-prune-')).replaceAll('\\', '/');
const outside = `${root}/outside`;
mkdirSync(outside);
writeFileSync(`${outside}/precious.md`, 'not part of the knowledge base');

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const kbFor = (name: string): string => {
  const kb = `${root}/${name}/kb`;
  mkdirSync(`${kb}/_archive/2026-10-13/Mailbox/threads/budget`, { recursive: true });
  writeFileSync(`${kb}/_archive/2026-10-13/Mailbox/threads/budget/budget.md`, '# Budget');
  writeFileSync(`${kb}/_archive/2026-10-13/notes.md`, 'twelve bytes');
  return kb;
};

describe('the disk of a prune', () => {
  it('lists every file under a folder with its size and time, and a folder that is not there lists none', async () => {
    const kb = kbFor('tree');
    const disk = createPruneDisk(createRemoveFileWithin(kb));
    const listed = await disk.tree(`${kb}/_archive/2026-10-13`);

    expect(listed.ok && listed.value.map((file) => [file.path, file.size])).toEqual([
      [`${kb}/_archive/2026-10-13/Mailbox/threads/budget/budget.md`, 8],
      [`${kb}/_archive/2026-10-13/notes.md`, 12],
    ]);
    expect(listed.ok && listed.value.every((file) => !Number.isNaN(Date.parse(file.modified)))).toBe(true);
    expect((await disk.tree(`${kb}/_archive/absent`)).ok).toBe(false);
    expect(await disk.sizeOf(`${kb}/_archive/2026-10-13/notes.md`)).toBe(12);
    expect(await disk.sizeOf(`${kb}/_archive/absent.md`)).toBeUndefined();
  });

  it('takes away the folders a delete left empty, up to the folder of the source, and stops at one that holds a file', async () => {
    const kb = kbFor('empty');
    const disk = createPruneDisk(createRemoveFileWithin(kb));
    expect(await disk.remove(`${kb}/_archive/2026-10-13/Mailbox/threads/budget/budget.md`)).toEqual(ok(undefined));

    await disk.removeEmpty(`${kb}/_archive/2026-10-13/Mailbox/threads/budget`, `${kb}/_archive`);

    expect(existsSync(`${kb}/_archive/2026-10-13/Mailbox`)).toBe(false);
    expect(existsSync(`${kb}/_archive/2026-10-13/notes.md`)).toBe(true);
    expect(existsSync(`${kb}/_archive`)).toBe(true);
  });

  it('lists a link in the knowledge base as one file and does not follow it, so a prune of its folder deletes the link only', async () => {
    const kb = kbFor('link');
    symlinkSync(outside, `${kb}/_archive/2026-10-13/linked`, 'junction');
    const disk = createPruneDisk(createRemoveFileWithin(kb));
    const listed = await disk.tree(`${kb}/_archive/2026-10-13`);
    const paths = listed.ok ? listed.value.map((file) => file.path) : [];

    expect(paths).toContain(`${kb}/_archive/2026-10-13/linked`);
    expect(paths.some((path) => path.endsWith('precious.md'))).toBe(false);
    for (const path of paths) await disk.remove(path);
    for (const path of paths) await disk.removeEmpty(dirname(path), `${kb}/_archive`);

    expect(existsSync(`${kb}/_archive/2026-10-13`)).toBe(false);
    expect(existsSync(`${outside}/precious.md`)).toBe(true);
  });
});
