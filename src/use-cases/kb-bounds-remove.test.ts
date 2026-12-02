import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import { removableWithinKb } from './kb-bounds.ts';
import type { RemoveFile } from './ports/files.ts';

const guarded = (): { readonly removed: string[]; readonly remove: RemoveFile } => {
  const removed: string[] = [];
  const remove = removableWithinKb(async (path) => {
    removed.push(path);
    return ok(undefined);
  }, 'C:/data/kb');
  return { removed, remove };
};

describe('deleting files only inside the knowledge base', () => {
  it('a file inside the knowledge base is deleted', async () => {
    const { removed, remove } = guarded();

    expect(await remove('C:/data/kb/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget/budget.md')).toEqual(ok(undefined));
    expect(removed).toStrictEqual(['C:/data/kb/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget/budget.md']);
  });

  it('a file outside the knowledge base, or in a folder beside it, is refused and nothing is deleted', async () => {
    const { removed, remove } = guarded();

    for (const path of ['C:/data/notes.md', 'C:/data/kb-old/Mailbox/budget.md']) {
      const done = await remove(path);
      expect(done).toEqual({ ok: false, error: { kind: 'write-failed', path, message: `outside the knowledge base C:/data/kb: ${path}` } });
    }
    expect(removed).toHaveLength(0);
  });

  it('a path that starts inside the knowledge base and climbs out of it with .. is refused', async () => {
    const { removed, remove } = guarded();

    const done = await remove('C:/data/kb/Mailbox/../../notes.md');

    expect(done.ok).toBe(false);
    expect(removed).toHaveLength(0);
  });
});
