import { describe, expect, it } from 'bun:test';
import type { DriveItem } from './drive-item.ts';
import { fileChange, fileGone, noteOf } from './file-change.ts';
import type { FileWritten } from './file-change.ts';
import type { ItemOf } from './item-change.ts';
import type { ManifestEntry } from './worklist.ts';

const ITEM: ItemOf = { sourceKind: 'site', source: 'Espace Contoso', key: '01ABC', kbRoot: 'kb' };
const NOTE = 'kb/Library/Contrat.docx.md';
const WHEN = '2026-07-23T08:15:00Z';

const file = (over: Partial<DriveItem> = {}): DriveItem => ({
  id: '01ABC',
  name: 'Contrat.docx',
  kind: 'file',
  size: 4096,
  path: 'Contrat.docx',
  lastModified: WHEN,
  cTag: 'c2',
  webUrl: 'https://tenant.sharepoint.com/sites/X/Contrat.docx',
  ...over,
});

const recorded = (over: Partial<ManifestEntry> = {}): ManifestEntry => ({ path: 'Contrat.docx', cTag: 'c1', outputs: [NOTE], modified: '2026-07-20T10:00:00Z', ...over });

const written = (over: Partial<FileWritten> = {}): FileWritten => ({
  item: ITEM,
  file: file(),
  before: recorded(),
  outputs: [NOTE],
  archived: () => undefined,
  own: new Set(),
  ...over,
});

describe('the note of a file', () => {
  it('the note of a file is its markdown file, though its conversion wrote a picture first', () => {
    expect(noteOf(['kb/Library/Contrat.docx.assets/image1.png', NOTE])).toBe(NOTE);
  });
});

describe('the row of a file that a run converted', () => {
  it('a different version in the record gives an updated row for its content', () => {
    expect(fileChange(written())).toEqual({
      sourceKind: 'site',
      source: 'Espace Contoso',
      key: '01ABC',
      who: 'unknown',
      kind: 'updated',
      what: ['content'],
      when: WHEN,
      path: 'Library/Contrat.docx.md',
    });
  });

  it('a record that kept the time of the change and no cTag, of a file at that time, gives no content row', () => {
    expect(fileChange(written({ before: recorded({ cTag: '', modified: WHEN }) }))).toBeUndefined();
  });

  it('a file that the record holds with no note gives an added row when it converts now', () => {
    expect(fileChange(written({ before: recorded({ outputs: [] }) }))?.kind).toBe('added');
  });

  it('a file with no time of change gives a row with no time', () => {
    expect(fileChange(written({ file: file({ lastModified: '' }) }))).not.toHaveProperty('when');
  });
});

describe('the row of a file gone from its library', () => {
  it('a file that the record holds with no note gives no row when it is gone', () => {
    expect(fileGone(ITEM, [], () => undefined)).toBeUndefined();
  });
});
