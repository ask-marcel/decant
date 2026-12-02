import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoveFileWithin } from './remove-file.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-remove-'));
const kb = join(root, 'kb');
const outside = join(root, 'outside');
mkdirSync(join(kb, 'Mailbox'), { recursive: true });
mkdirSync(outside);
writeFileSync(join(outside, 'precious.md'), 'not part of the knowledge base');
// A link of its own for each test, so the order of the tests does not matter. A junction on Windows
// needs no rights; elsewhere the same call makes a symlink to the folder.
const linkNamed = (name: string): string => {
  const link = join(kb, 'Mailbox', name);
  symlinkSync(outside, link, 'junction');
  return link;
};

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('deleting a file of the knowledge base on disk', () => {
  it('a file of the knowledge base is deleted, and a file that is not there is no error', async () => {
    const note = join(kb, 'Mailbox', 'budget.md');
    writeFileSync(note, 'the budget');
    const remove = createRemoveFileWithin(kb);

    expect(await remove(note)).toEqual({ ok: true, value: undefined });
    expect(existsSync(note)).toBe(false);
    expect(await remove(note)).toEqual({ ok: true, value: undefined });
    expect(await remove(join(kb, 'Absent', 'gone.md'))).toEqual({ ok: true, value: undefined });
  });

  it('a file reached through a link in the knowledge base that points outside it is refused and stays', async () => {
    const through = join(linkNamed('through'), 'precious.md');

    const done = await createRemoveFileWithin(kb)(through);

    expect(done.ok === false && done.error.message).toContain('outside the knowledge base');
    expect(existsSync(join(outside, 'precious.md'))).toBe(true);
  });

  it('a delete of the link itself removes the link only, never the files it points to', async () => {
    const link = linkNamed('itself');

    const done = await createRemoveFileWithin(kb)(link);

    expect(done).toEqual({ ok: true, value: undefined });
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(outside, 'precious.md'))).toBe(true);
  });
});
