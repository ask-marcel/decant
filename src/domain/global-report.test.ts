import { describe, expect, it } from 'bun:test';
import { renderGlobalReport } from './global-report.ts';

const CLEAN = { source: 'Espace Contoso', counts: '12 converted, 0 moved, 0 archived, 0 skipped, 0 failed.', skipped: [], failed: [], givenUp: [], archived: [] };

describe('one report covering everything a run touched', () => {
  it('a source that left something behind gets its own section, with its counts and its lists', () => {
    const rendered = renderGlobalReport({
      at: '2026-08-27T21:00:00Z',
      ran: [
        {
          source: 'SW Project (Fabrikam instance)',
          counts: '4 converted, 0 moved, 0 archived, 1 skipped, 1 failed.',
          skipped: [{ path: 'Projets/big.zip', reason: 'larger than the 50 MB cap' }],
          failed: [{ path: 'Projets/Findings.xlsx', reason: 'read-failed: the source timed out' }],
          givenUp: [],
          archived: [],
        },
      ],
      stale: [],
    });

    expect(rendered).toContain('## SW Project (Fabrikam instance)');
    expect(rendered).toContain('4 converted, 0 moved, 0 archived, 1 skipped, 1 failed.');
    expect(rendered).toContain('- Projets/big.zip: larger than the 50 MB cap');
    expect(rendered).toContain('- Projets/Findings.xlsx: read-failed: the source timed out');
  });

  it('a failure the source refused is listed without the word permanent, as in the report of the source', () => {
    const failed = [
      { path: 'Projets/Plan.docx', reason: 'permanent: the conversion took longer than 120 s and was stopped' },
      { path: 'Projets/Deck.pptx', reason: 'the pictures could not be read: permanent: accessDenied: Access denied' },
    ];
    const rendered = renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [{ ...CLEAN, failed }], stale: [] });

    expect(rendered).toContain('- Projets/Plan.docx: the conversion took longer than 120 s and was stopped');
    expect(rendered).toContain('- Projets/Deck.pptx: the pictures could not be read: accessDenied: Access denied');
    expect(rendered).not.toContain('permanent');
  });

  it('a source that converted everything says so, rather than showing three empty lists', () => {
    const rendered = renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [CLEAN], stale: [] });

    expect(rendered).toContain('## Espace Contoso');
    expect(rendered).toContain('Nothing was left behind.');
    expect(rendered).not.toContain('Left in place');
    expect(rendered).not.toContain('Failed');
  });

  it('a source the run did not touch is named with the date it last ran, so its silence does not read as clean', () => {
    const rendered = renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [CLEAN], stale: [{ name: 'My mailbox', lastRun: '2026-08-20T08:00:00Z' }] });

    expect(rendered).toContain('Not rechecked by this run');
    expect(rendered).toContain('- My mailbox: last ran 2026-08-20T08:00:00Z');
  });

  it('nothing stale means no tail at all, so a run that covered every source reads as complete', () => {
    const rendered = renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [CLEAN], stale: [] });

    expect(rendered).not.toContain('Not rechecked');
  });

  it('the file says when it was written, since it is rewritten each run rather than appended to', () => {
    const rendered = renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [CLEAN], stale: [] });

    expect(rendered.startsWith('# What did not reach the knowledge base')).toBe(true);
    expect(rendered).toContain('2026-08-27T21:00:00Z');
    expect(rendered.endsWith('\n')).toBe(true);
  });

  it('several sources are sectioned in the order the run took them, so the file reads as the run ran', () => {
    const rendered = renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [CLEAN, { ...CLEAN, source: 'Direction' }], stale: [] });

    expect(rendered.indexOf('## Espace Contoso')).toBeLessThan(rendered.indexOf('## Direction'));
  });
});

describe('the shape of the file itself', () => {
  // Pinned whole rather than by fragments: this renderer produces a document, and where its blank
  // lines fall is most of what makes it readable. `toContain` cannot see a layout that has collapsed.
  it('reads as one document: the heading, when it was written, a section per source, then the tail', () => {
    const rendered = renderGlobalReport({
      at: '2026-08-27T21:00:00Z',
      ran: [
        {
          source: 'Espace Contoso',
          counts: '1 converted, 0 moved, 0 archived, 1 skipped, 0 failed.',
          skipped: [{ path: 'Projets/big.zip', reason: 'larger than the 50 MB cap' }],
          failed: [],
          givenUp: [],
          archived: [],
        },
      ],
      stale: [{ name: 'Mailbox', lastRun: '2026-08-20T08:00:00Z' }],
    });

    expect(rendered).toBe(`# What did not reach the knowledge base

Written 2026-08-27T21:00:00Z.

## Espace Contoso

1 converted, 0 moved, 0 archived, 1 skipped, 0 failed.

Left in place, nothing was written for these:
- Projets/big.zip: larger than the 50 MB cap

## Not rechecked by this run

- Mailbox: last ran 2026-08-20T08:00:00Z
`);
  });

  it('a clean run with nothing stale ends after its last source, with no empty tail left hanging', () => {
    expect(renderGlobalReport({ at: '2026-08-27T21:00:00Z', ran: [CLEAN], stale: [] })).toBe(`# What did not reach the knowledge base

Written 2026-08-27T21:00:00Z.

## Espace Contoso

12 converted, 0 moved, 0 archived, 0 skipped, 0 failed.

Nothing was left behind.
`);
  });

  // The sources have let these files go, so this is the one place that names them, after the sources
  // and before those the run did not touch.
  it('the files that would not move under the archive are named in a section of their own, with why', () => {
    const stuck = [{ path: 'SharePoint sites/Espace Contoso/Documents/Contrat.docx.md', reason: 'write-failed: EBUSY (since 2026-10-14)' }];
    const rendered = renderGlobalReport({ at: '2026-10-15T09:00:00Z', ran: [CLEAN], stale: [{ name: 'My mailbox', lastRun: '2026-10-01T08:00:00Z' }], stuck });

    expect(rendered).toContain(
      '## Could not be moved to the archive\n\nEach run tries to move these again before it starts.\n\n- SharePoint sites/Espace Contoso/Documents/Contrat.docx.md: write-failed: EBUSY (since 2026-10-14)\n'
    );
    expect(rendered.indexOf('## Espace Contoso')).toBeLessThan(rendered.indexOf('## Could not be moved'));
    expect(rendered.indexOf('## Could not be moved')).toBeLessThan(rendered.indexOf('## Not rechecked'));
    expect(renderGlobalReport({ at: '2026-10-15T09:00:00Z', ran: [CLEAN], stale: [], stuck: [] })).not.toContain('## Could not be moved');
  });

  // While the ledger will not read, no run moves what it lists, so the note says that in place of the
  // retry, above the files this run let go.
  it('a ledger that would not read is named with why, in place of the retry, above the files of this run alone', () => {
    const stuck = [{ path: 'To Do/Tasks/2026-09-01/Book the venue.md', reason: 'write-failed: EBUSY (since 2026-10-15)' }];
    const rendered = renderGlobalReport({ at: '2026-10-15T09:00:00Z', ran: [CLEAN], stale: [], stuck, stuckUnread: 'invalid-json' });
    const bare = renderGlobalReport({ at: '2026-10-15T09:00:00Z', ran: [CLEAN], stale: [], stuck: [], stuckUnread: 'read-failed' });

    expect(rendered).toContain(
      '## Could not be moved to the archive\n\nThe list of these files, .sync-aside.json, could not be read (invalid-json). No run moves them, or adds to the list, until it is repaired or deleted. Below are the files of this run alone.\n\n- To Do/Tasks/2026-09-01/Book the venue.md: write-failed: EBUSY (since 2026-10-15)\n'
    );
    expect(rendered).not.toContain('Each run tries to move these again');
    expect(bare).toContain('could not be read (read-failed). No run moves them, or adds to the list, until it is repaired or deleted.\n');
    expect(bare).not.toContain('Below are the files');
  });

  it('a run that stopped early says so, so a file listing two sources is not read as covering twenty', () => {
    expect(renderGlobalReport({ at: '2026-08-28T20:00:00Z', ran: [CLEAN], stale: [], stopped: 'enumerate: token expired' })).toBe(`# What did not reach the knowledge base

Written 2026-08-28T20:00:00Z.

The run stopped early at enumerate: token expired. The sources after it were not reached.

## Espace Contoso

12 converted, 0 moved, 0 archived, 0 skipped, 0 failed.

Nothing was left behind.
`);
  });
});
