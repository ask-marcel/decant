import { describe, expect, it } from 'bun:test';
import { renderBytes, renderPruneLine, renderPruneSource, renderPruneTotal } from './render-prune.ts';

const mailbox = { source: 'Mailbox', pruned: 12, kept: 3, bytes: 4_404_019, stuck: 0, lines: [] };
const calendar = { source: 'Calendar', pruned: 8, kept: 2, bytes: 2_000_000, stuck: 1, lines: [] };

describe('the words of a prune', () => {
  it('a source says what it pruned, what a rule kept and what the store lost', () => {
    expect(renderPruneSource(mailbox, false)).toBe('Mailbox: 12 pruned, 3 kept by a rule, 4.2 MB freed');
    expect(renderPruneSource(mailbox, true)).toBe('Mailbox: 12 to prune, 3 kept by a rule, 4.2 MB to free');
    expect(renderPruneSource(calendar, false)).toBe('Calendar: 8 pruned, 2 kept by a rule, 1.9 MB freed, 1 file not deleted (kept in .sync-aside.json for the next run)');
  });

  it('the total adds up every source', () => {
    expect(renderPruneTotal([mailbox, calendar], false)).toBe('prune: 20 pruned, 5 kept by a rule, 6.1 MB freed, 1 file not deleted (kept in .sync-aside.json for the next run)');
    expect(renderPruneTotal([], true)).toBe('prune (dry run): 0 to prune, 0 kept by a rule, 0 bytes to free');
    expect(renderPruneTotal([{ ...calendar, stuck: 2 }], false)).toContain('2 files not deleted');
  });

  it('a line of a dry run gives the action, the note and why', () => {
    expect(renderPruneLine({ action: 'prune', path: 'Mailbox/threads/2026-10-01-1a2b-Budget/Budget.md', why: 'last message 2026-10-01' })).toBe(
      '  prune  Mailbox/threads/2026-10-01-1a2b-Budget/Budget.md (last message 2026-10-01)'
    );
    expect(renderPruneLine({ action: 'keep', path: 'Mailbox/threads/2026-09-12-3c4d-Offer/Offer.md', why: 'open follow-up flag' })).toBe(
      '  keep   Mailbox/threads/2026-09-12-3c4d-Offer/Offer.md (open follow-up flag)'
    );
  });

  it('a size reads in bytes, in KB, then in MB', () => {
    expect(renderBytes(1023)).toBe('1023 bytes');
    expect(renderBytes(1536)).toBe('1.5 KB');
    expect(renderBytes(1_048_576)).toBe('1.0 MB');
  });
});
