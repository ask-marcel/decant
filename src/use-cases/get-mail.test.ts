import { describe, expect, it } from 'bun:test';
import type { GetTarget } from '../domain/get-target.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import type { Got } from './get-file.ts';
import { createGetMail } from './get-mail.ts';
import type { RenderedThread, RenderThreadInput, RenderThreadOutcome } from './render-thread.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import type { StepError } from './ports/step-error.ts';

const CONV = 'AAQkAD-conv';
const LINK = 'https://outlook.office365.com/owa/?ItemID=AAMk-reply';
const NOTE = 'threads/2026-11-10-abc1234567-contrat-contoso/contrat-contoso.md';

const message = (over: Partial<MailMessage> = {}): MailMessage => ({
  id: 'AAMk-first',
  conversationId: CONV,
  subject: 'Contrat Contoso',
  received: '2026-11-10T09:31:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
  ...over,
});

const REPLY = message({ id: 'AAMk-reply', subject: 'RE: Contrat Contoso', received: '2026-11-12T08:00:00Z' });

const THREAD: RenderedThread = {
  record: {
    folder: '2026-11-10-abc1234567-contrat-contoso',
    conversationIds: [CONV],
    file: NOTE,
    messageIds: ['AAMk-first', 'AAMk-reply'],
    lastMessage: REPLY.received,
    attachments: [],
    inlineImages: [],
  },
  linked: {},
  attachments: {},
  filesSkipped: [],
  filesFailed: [],
};

const rendered: RenderThreadOutcome = { kind: 'rendered', thread: THREAD };

// The thread written, with files of it that failed, as the rendering reports them.
const failing = (...filesFailed: RenderedThread['filesFailed']): Result<RenderThreadOutcome, MailReaderError> => ok({ kind: 'rendered', thread: { ...THREAD, filesFailed } });

// What the write says when Windows refuses a path as too long.
const tooLong = (path: string, length: number): string =>
  `write-failed: ENOENT: no such file or directory, open '${path}.~1a2b3c' (the path has ${length} characters, and Windows accepts at most 259)`;

type Seeds = { reader?: MailReaderSeed; outcome?: Result<RenderThreadOutcome, MailReaderError> };

const get = async (
  target: Exclude<GetTarget, { kind: 'file' | 'local' }>,
  seeds: Seeds = {}
): Promise<{ got: Result<Got, StepError>; asked: RenderThreadInput[]; reader: ReturnType<typeof createMailReaderFake> }> => {
  const asked: RenderThreadInput[] = [];
  const reader = createMailReaderFake({
    conversations: { [CONV]: [REPLY, message()] },
    headers: { 'AAMk-first': [{ name: 'Message-ID', value: '<first@example.com>' }] },
    messageLinks: { [LINK]: 'AAMk-reply' },
    ...seeds.reader,
  });
  const getMail = createGetMail({
    reader,
    mailboxRoot: 'kb/Picked/Mailbox',
    renderThread: async (input) => {
      asked.push(input);
      return seeds.outcome ?? ok(rendered);
    },
  });
  return { got: await getMail({ target, maxBytes: 1000 }), asked, reader };
};

describe('getting one mail conversation', () => {
  it('the id of one message gives its whole conversation, written as one thread, and its note is named', async () => {
    const { got, asked } = await get({ kind: 'mail', id: 'AAMk-reply' });

    expect(got).toEqual({ ok: true, value: { path: `kb/Picked/Mailbox/${NOTE}` } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ conversationIds: [CONV], label: 'Contrat Contoso', folder: '', maxBytes: 1000, linked: {}, attachments: {} });
  });

  // The oldest message names the thread, as in a sync: a reply or a draft carries a later time and
  // would name it after itself.
  it('the thread is named from its oldest message, so the same conversation always lands in the same place', async () => {
    const { asked, reader } = await get({ kind: 'mail', id: 'AAMk-reply' });

    expect(reader.calls.filter((call) => call.startsWith('headers:'))).toEqual(['headers:AAMk-first']);
    expect(asked[0]).toMatchObject({ root: '<first@example.com>', threadId: threadIdOf('<first@example.com>') });
  });

  it('the address of a mail in Outlook on the web gives the same conversation', async () => {
    const { got, reader } = await get({ kind: 'mail-link', url: LINK });

    expect(got).toEqual({ ok: true, value: { path: `kb/Picked/Mailbox/${NOTE}` } });
    expect(reader.calls).toContain('conversationOf:AAMk-reply');
  });

  it('an id that is the id of a conversation, not of a message, is read as the conversation', async () => {
    const { got, asked } = await get({ kind: 'mail', id: CONV });

    expect(got.ok).toBe(true);
    expect(asked[0]?.conversationIds).toEqual([CONV]);
  });

  it('an id that is neither a message nor a conversation fails, saying so', async () => {
    const { got, asked } = await get({ kind: 'mail', id: 'AAMk-unknown' });

    expect(got).toEqual({ ok: false, error: { step: 'readConversation', cause: 'not-found', message: 'no mail message and no conversation has this id' } });
    expect(asked).toHaveLength(0);
  });

  it('an id that Graph refuses in the conversation filter fails the same way, saying that nothing has this id', async () => {
    const refused = { kind: 'permanent', status: 400, message: 'ErrorInvalidValueForFilter: The value in the filter is invalid.' } as const;
    const { got, asked } = await get({ kind: 'mail', id: 'AAMk-unknown' }, { reader: { failCalls: { conversation: refused } } });

    expect(got).toEqual({ ok: false, error: { step: 'readConversation', cause: 'not-found', message: 'no mail message and no conversation has this id' } });
    expect(asked).toHaveLength(0);
  });

  it('a busy Graph while the conversation is read fails at the conversation, and is not taken for an unknown id', async () => {
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { reader: { failCalls: { conversation: { kind: 'transient', message: 'Graph is busy' } } } });

    expect(got).toEqual({ ok: false, error: { step: 'readConversation', cause: 'transient', message: 'Graph is busy' } });
  });

  it('a Message-ID gives the conversation of the mail that carries it, written as one thread', async () => {
    const { got, asked } = await get({ kind: 'internet-message-id', id: '<reply@example.com>' }, { reader: { messageIds: { '<reply@example.com>': [CONV] } } });

    expect(got).toEqual({ ok: true, value: { path: `kb/Picked/Mailbox/${NOTE}` } });
    expect(asked[0]).toMatchObject({ conversationIds: [CONV], label: 'Contrat Contoso', root: '<first@example.com>' });
  });

  it('a Message-ID that two copies of one mail carry, in Inbox and in Sent Items, gives one thread from the first copy', async () => {
    const { asked } = await get({ kind: 'internet-message-id', id: '<reply@example.com>' }, { reader: { messageIds: { '<reply@example.com>': [CONV, 'AAQkAD-other'] } } });

    expect(asked).toHaveLength(1);
    expect(asked[0]?.conversationIds).toEqual([CONV]);
  });

  it('a Message-ID that no mail of the mailbox carries fails at findMessage, saying so', async () => {
    const { got, asked } = await get({ kind: 'internet-message-id', id: '<unknown@example.com>' });

    expect(got).toEqual({ ok: false, error: { step: 'findMessage', cause: 'not-found', message: 'no mail in this mailbox has this Message-ID' } });
    expect(asked).toHaveLength(0);
  });

  it('a busy Graph while the Message-ID is searched fails at findMessage with what Graph said', async () => {
    const busy = { kind: 'transient', message: 'Graph is busy' } as const;
    const { got } = await get({ kind: 'internet-message-id', id: '<reply@example.com>' }, { reader: { failCalls: { conversationsOfInternetMessageId: busy } } });

    expect(got).toEqual({ ok: false, error: { step: 'findMessage', cause: 'transient', message: 'Graph is busy' } });
  });

  it('an address that names no message fails at the address', async () => {
    const { got } = await get({ kind: 'mail-link', url: 'https://outlook.office.com/mail/elsewhere' });

    expect(got).toEqual({ ok: false, error: { step: 'resolveAddress', cause: 'permanent', message: 'the address names no message' } });
  });

  it('a lapsed sign-in fails at the message, and is not taken for an unknown id', async () => {
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { reader: { failWith: { kind: 'auth', message: 'sign in again' } } });

    expect(got).toEqual({ ok: false, error: { step: 'findMessage', cause: 'auth', message: 'sign in again' } });
  });

  it('a conversation whose headers cannot be read fails, since nothing then says where the thread belongs', async () => {
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { reader: { failCalls: { messageHeaders: { kind: 'transient', message: 'Graph is busy' } } } });

    expect(got).toEqual({ ok: false, error: { step: 'findThread', cause: 'transient', message: 'Graph is busy' } });
  });

  it('a thread that cannot be written, or that holds no message, fails saying so', async () => {
    const refused = await get({ kind: 'mail', id: 'AAMk-reply' }, { outcome: err({ kind: 'permanent', message: 'thread refused' }) });
    const empty = await get({ kind: 'mail', id: 'AAMk-reply' }, { outcome: ok({ kind: 'empty' }) });

    expect(refused.got).toEqual({ ok: false, error: { step: 'writeThread', cause: 'permanent', message: 'thread refused' } });
    expect(empty.got).toEqual({ ok: false, error: { step: 'writeThread', cause: 'empty', message: 'the conversation holds no message to write' } });
  });

  // A get in a long export folder is not refused at the start: Windows refuses the write, and the
  // write says the path and its length.
  it('a thread whose note is too long for Windows fails at writeThread, with the path and its length', async () => {
    const note = `kb/Picked/Mailbox/${NOTE}`;
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { outcome: err({ kind: 'permanent', message: tooLong(note, 270) }) });

    expect(got).toEqual({ ok: false, error: { step: 'writeThread', cause: 'permanent', message: tooLong(note, 270) } });
  });

  // The note is written after the files of the thread, and can fit where a file under it does not.
  // A get that answered with the note alone left the file missing without a word.
  it('a thread whose attachment could not be written fails at writeThread, naming the note, the attachment, its path and its length', async () => {
    const attachment = 'kb/Picked/Mailbox/threads/2026-11-10-abc1234567-contrat-contoso/_attachments/Offre-4db6e62d.pdf.md';
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { outcome: failing({ path: `${NOTE}: Offre.pdf`, reason: tooLong(attachment, 263) }) });

    expect(got).toEqual({
      ok: false,
      error: {
        step: 'writeThread',
        cause: 'write-failed',
        message: `the thread is at kb/Picked/Mailbox/${NOTE}, but these files of it could not be written: ${NOTE}: Offre.pdf: ${tooLong(attachment, 263)}`,
      },
    });
  });

  it('a thread whose linked files could not be written fails at writeThread the same way, naming each linked file', async () => {
    const linked = 'kb/Picked/Mailbox/threads/2026-11-10-abc1234567-contrat-contoso/Tarifs 2027-9c1d2e3f.xlsx.md';
    const sheet = { path: `${NOTE}: Tarifs 2027.xlsx`, reason: tooLong(linked, 261) };
    const deck = { path: `${NOTE}: Revue.pptx`, reason: tooLong(linked, 262) };
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { outcome: failing(sheet, deck) });

    expect(got.ok === false && got.error.message).toBe(
      `the thread is at kb/Picked/Mailbox/${NOTE}, but these files of it could not be written: ${sheet.path}: ${sheet.reason}; ${deck.path}: ${deck.reason}`
    );
  });

  // A file the conversion could not read is a fact about the file, and a sync reports it the same
  // way: the get still answers with the thread.
  it('a thread whose attachment failed for a reason other than its write still answers with its note', async () => {
    const { got } = await get({ kind: 'mail', id: 'AAMk-reply' }, { outcome: failing({ path: `${NOTE}: Offre.pdf`, reason: 'transient: Graph is busy' }) });

    expect(got).toEqual({ ok: true, value: { path: `kb/Picked/Mailbox/${NOTE}` } });
  });
});
