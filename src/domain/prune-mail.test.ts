import { describe, expect, it } from 'bun:test';
import { emptyMailboxState } from './mail-state.ts';
import type { MailboxState, ThreadRecord } from './mail-state.ts';
import type { MessageRecord } from './message-record.ts';
import { mailUnits } from './prune-mail.ts';

const message = (id: string, marks: Partial<MessageRecord> = {}): MessageRecord => ({
  id,
  received: '2026-10-01T09:00:00Z',
  subject: 'Budget',
  to: [],
  cc: [],
  folder: 'Inbox',
  folderId: 'AAMk-inbox',
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  draft: false,
  internetMessageId: '',
  preview: '',
  attachments: [],
  linked: [],
  ...marks,
});

const thread = (messages: ReadonlyArray<MessageRecord>): ThreadRecord => ({
  folder: 'f',
  conversationIds: ['c'],
  file: 'threads/f/note.md',
  messageIds: messages.map((one) => one.id),
  lastMessage: '2026-10-01T09:00:00Z',
  attachments: [],
  inlineImages: [],
  messages,
});

const KNOWN = { deletedItems: 'AAMk-bin', junkEmail: 'AAMk-junk' };

const liveOf = (state: MailboxState): ReadonlyArray<readonly [string, string | undefined]> => mailUnits(state, 'kb/Mailbox', []).map((unit) => [unit.row.key, unit.facts.live]);

describe('a draft in the trash or in the junk folder', () => {
  it('does not keep its thread, found by the id of the folder in each language', () => {
    const state: MailboxState = {
      ...emptyMailboxState(),
      wellKnown: KNOWN,
      threads: {
        bin: thread([message('1'), message('2', { draft: true, folder: 'Éléments supprimés', folderId: 'AAMk-bin' })]),
        junk: thread([message('3', { draft: true, folder: 'Junk Email', folderId: 'AAMk-junk' })]),
        drafts: thread([message('4', { draft: true, folder: 'Drafts', folderId: 'AAMk-drafts' })]),
      },
    };

    expect(liveOf(state)).toEqual([
      ['bin', undefined],
      ['junk', undefined],
      ['drafts', 'unsent draft'],
    ]);
  });

  it('keeps its thread when the state has no id for that folder, or when the draft has no folder id', () => {
    const unknown: MailboxState = { ...emptyMailboxState(), threads: { bin: thread([message('1', { draft: true, folderId: 'AAMk-bin' })]) } };
    const noFolder: MailboxState = { ...emptyMailboxState(), wellKnown: KNOWN, threads: { old: thread([message('2', { draft: true, folderId: '' })]) } };

    expect(liveOf(unknown)).toEqual([['bin', 'unsent draft']]);
    expect(liveOf(noFolder)).toEqual([['old', 'unsent draft']]);
  });

  it('an open flag on a message in the trash still keeps the thread', () => {
    const state: MailboxState = { ...emptyMailboxState(), wellKnown: KNOWN, threads: { flag: thread([message('1', { flag: 'flagged', folderId: 'AAMk-bin' })]) } };

    expect(liveOf(state)).toEqual([['flag', 'open follow-up flag']]);
  });
});
