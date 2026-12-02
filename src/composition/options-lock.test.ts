import { describe, expect, it } from 'bun:test';
import { lockCommand, parseOptions } from './options.ts';

const lock = (line: string): string | undefined => {
  const parsed = parseOptions(line.length === 0 ? [] : line.split(' '));
  return parsed.ok ? lockCommand(parsed.value) : 'not parsed';
};

describe('taking the lock of the knowledge base', () => {
  it('each run that writes takes the lock under the name of its command, and a dry run takes none', () => {
    expect(lock('update')).toBe('update');
    expect(lock('--mailbox')).toBe('sync');
    expect(lock('')).toBe('sync');
    expect(lock('get AAMkAGI2TG93AAA=')).toBe('get');
    expect(lock('update --dry-run')).toBeUndefined();
    expect(lock('--mailbox --dry-run')).toBeUndefined();
  });
});
