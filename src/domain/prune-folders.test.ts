import { describe, expect, it } from 'bun:test';
import { archiveUnits, pickedUnits } from './prune-folders.ts';

describe('the day folders of the archive', () => {
  it('a folder named by a day, or by a day and a number, is a unit aged by its day; another name is none', () => {
    const units = archiveUnits(
      'kb',
      ['2026-10-13', '2026-10-13-12', 'x2026-10-13', '2026-10-13x', '2026-02-30', 'notes'].map((name) => ({ name, files: [`kb/_archive/${name}/a.md`] }))
    );

    expect(units.map((unit) => [unit.row.key, unit.facts.age, unit.note, unit.ageLabel, unit.files])).toEqual([
      ['2026-10-13', '2026-10-13', '_archive/2026-10-13', 'moved aside on', ['kb/_archive/2026-10-13/a.md']],
      ['2026-10-13-12', '2026-10-13', '_archive/2026-10-13-12', 'moved aside on', ['kb/_archive/2026-10-13-12/a.md']],
    ]);
  });
});

describe('the items of Picked', () => {
  const at = (path: string, modified = '2026-09-01T09:00:00Z'): { readonly path: string; readonly modified: string } => ({ path, modified });
  const F = 'kb/Picked/Files/Site/Docs';

  it('a unit is aged by the latest time one of its files was written', () => {
    const units = pickedUnits(
      'kb',
      [{ folder: 'kb/Picked/Mailbox/threads/t', files: [at('kb/Picked/Mailbox/threads/t/n.md', '2026-09-03T09:00:00Z'), at('kb/Picked/Mailbox/threads/t/a.pdf')] }],
      []
    );

    expect(units.map((unit) => [unit.row.key, unit.facts.age, unit.ageLabel])).toEqual([['Mailbox/threads/t', '2026-09-03T09:00:00Z', 'written']]);
  });

  it('an archive unpacked into its folder is one unit, with a saved mail inside it, and a note has the files under its name', () => {
    const units = pickedUnits(
      'kb',
      [],
      [
        at(`${F}/Pack.zip/Pack.zip`),
        at(`${F}/Pack.zip/Notes.docx.md`),
        at(`${F}/Pack.zip/Fwd.eml/Fwd.eml.md`),
        at(`${F}/Plan.md`),
        at(`${F}/Plan/image.png`),
        at(`${F}/Plan.media/slide.md`),
        at(`${F}/Plan.v2.md`),
      ]
    );

    expect(units.map((unit) => [unit.row.key, unit.files])).toEqual([
      ['Files/Site/Docs/Pack.zip', [`${F}/Pack.zip/Pack.zip`, `${F}/Pack.zip/Notes.docx.md`, `${F}/Pack.zip/Fwd.eml/Fwd.eml.md`]],
      ['Files/Site/Docs/Plan.md', [`${F}/Plan.md`, `${F}/Plan/image.png`, `${F}/Plan.media/slide.md`]],
      ['Files/Site/Docs/Plan.v2.md', [`${F}/Plan.v2.md`]],
    ]);
  });
});

describe('the items of Picked/Local', () => {
  const at = (path: string, modified = '2026-09-01T09:00:00Z'): { readonly path: string; readonly modified: string } => ({ path, modified });

  it('a local file is a unit with its note and its copies, aged by the latest time one of them was written', () => {
    const units = pickedUnits('kb', [], [at('kb/Picked/Local/Plan.docx.md'), at('kb/Picked/Local/Plan.docx'), at('kb/Picked/Local/Offer.pdf.md', '2026-12-05T09:00:00Z')]);

    expect(units.map((unit) => [unit.row.key, unit.note, unit.files, unit.facts.age])).toEqual([
      ['Local/Plan.docx.md', 'Picked/Local/Plan.docx.md', ['kb/Picked/Local/Plan.docx.md', 'kb/Picked/Local/Plan.docx'], '2026-09-01T09:00:00Z'],
      ['Local/Offer.pdf.md', 'Picked/Local/Offer.pdf.md', ['kb/Picked/Local/Offer.pdf.md'], '2026-12-05T09:00:00Z'],
    ]);
  });
});
