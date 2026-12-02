import { describe, expect, it } from 'bun:test';
import { lockCommand, parseOptions, USAGE } from './options.ts';

const parse = (line: string): ReturnType<typeof parseOptions> => parseOptions(line.length === 0 ? [] : line.split(' '));

const refused = (message: string): ReturnType<typeof parseOptions> => ({ ok: false, error: { kind: 'bad-option', message } });

describe('asking for a prune run', () => {
  it('prune takes a number of days, and a dry run, a folder and the keep options beside it', () => {
    expect(parse('prune --older-than 30 --dry-run --out C:/kb')).toMatchObject({ ok: true, value: { command: 'prune', olderThan: 30, dryRun: true, out: 'C:/kb' } });
    expect(parse('prune --prune-skip site,notebook --prune-skip archive --prune-keep-folder Projects --prune-keep-folder Legal --prune-keep-list keep.txt')).toMatchObject({
      ok: true,
      value: { command: 'prune', pruneSkip: ['site', 'notebook', 'archive'], pruneKeepFolders: ['Projects', 'Legal'], pruneKeepList: 'keep.txt' },
    });
  });

  it('prune with no number is accepted here: the number that update kept can still answer', () => {
    const parsed = parse('prune');

    expect(parsed).toMatchObject({ ok: true, value: { command: 'prune' } });
    expect(parsed.ok && parsed.value.olderThan).toBeUndefined();
  });

  it('a number of days that is not a whole number from 1 to 36500 is refused', () => {
    for (const bad of ['0', '36501', '7.5', '-3', 'off', 'week']) {
      expect(parse(`prune --older-than ${bad}`)).toEqual(refused(`--older-than expects a whole number of days from 1 to 36500, got: ${bad}`));
    }
    expect(parse('prune --older-than 36500')).toMatchObject({ ok: true, value: { olderThan: 36500 } });
    expect(parse('prune --older-than 1')).toMatchObject({ ok: true, value: { olderThan: 1 } });
  });

  it('a kind to leave out that prune does not know is refused with the list of the kinds', () => {
    expect(parse('prune --prune-skip site,people')).toEqual(
      refused('--prune-skip expects kinds from mailbox, calendar, todo, plan, site, loop, notebook, team, group, chats, archive, picked, with commas, got: site,people')
    );
    expect(parse('prune --prune-skip site,')).toEqual(
      refused('--prune-skip expects kinds from mailbox, calendar, todo, plan, site, loop, notebook, team, group, chats, archive, picked, with commas, got: site,')
    );
  });

  it('prune takes no source and none of the options of a sync', () => {
    expect(parse('prune --mailbox')).toEqual(refused('prune takes no source'));
    expect(parse('prune --since-days 7')).toEqual(refused('--since-days does not work with prune'));
    expect(parse('prune --prune-older-than 7')).toEqual(refused('--prune-older-than does not work with prune: give --older-than'));
  });

  it('--older-than works only with prune', () => {
    expect(parse('update --older-than 7')).toEqual(refused('--older-than works only with prune'));
  });

  it('prune holds the knowledge base, and a dry run of prune does not', () => {
    const real = parse('prune --older-than 7');
    const dry = parse('prune --older-than 7 --dry-run');

    expect(real.ok && lockCommand(real.value)).toBe('prune');
    expect(dry.ok && lockCommand(dry.value)).toBeUndefined();
  });
});

describe('keeping a prune number for every later sync', () => {
  it('a sync keeps a number of days, or off to remove it', () => {
    expect(parse('update --prune-older-than 30')).toMatchObject({ ok: true, value: { command: 'update', pruneOlderThan: 30 } });
    expect(parse('--mailbox --prune-older-than off')).toMatchObject({ ok: true, value: { pruneOlderThan: 'off' } });
  });

  it('a number to keep that is not a whole number from 1 to 36500, or off, is refused', () => {
    for (const bad of ['0', '36501', 'none', '']) {
      expect(parse(`update --prune-older-than ${bad}`.trim())).toEqual(
        bad === '' ? refused('--prune-older-than expects a value') : refused(`--prune-older-than expects a whole number of days from 1 to 36500, or off, got: ${bad}`)
      );
    }
  });

  it('the kinds to leave out and the keep folders go with a number to keep, never alone or with off', () => {
    expect(parse('update --prune-older-than 30 --prune-skip site --prune-keep-folder Projects')).toMatchObject({
      ok: true,
      value: { pruneOlderThan: 30, pruneSkip: ['site'], pruneKeepFolders: ['Projects'] },
    });
    expect(parse('update --prune-skip site')).toEqual(refused('--prune-skip works only with prune or --prune-older-than'));
    expect(parse('update --prune-older-than off --prune-keep-folder Projects')).toEqual(refused('--prune-keep-folder works only with prune or --prune-older-than'));
  });

  it('a keep list goes with a sync for this run, with or without a number', () => {
    expect(parse('update --prune-keep-list keep.txt')).toMatchObject({ ok: true, value: { pruneKeepList: 'keep.txt' } });
  });

  it('get takes none of the prune options', () => {
    expect(parse('get AAMkAGI= --prune-keep-list keep.txt')).toEqual(refused('--prune-keep-list does not work with get'));
  });

  it('the usage names the prune command and each prune option', () => {
    for (const name of ['prune --older-than <days>', '--prune-older-than <days|off>', '--prune-skip <kinds>', '--prune-keep-folder <name>', '--prune-keep-list <file>']) {
      expect(USAGE).toContain(name);
    }
  });
});
