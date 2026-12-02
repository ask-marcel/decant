import type { GetTarget } from '../domain/get-target.ts';
import { inReceivedOrder } from '../domain/mail-message.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import type { Result } from '../domain/result.ts';
import type { ReportEntry } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import { rootMessageId } from '../domain/root-message-id.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { bareSubject } from '../domain/thread-subject.ts';
import type { Got } from './get-file.ts';
import { badRequest, notFound } from './graph-status.ts';
import type { MailReader, MailReaderError } from './ports/mail-reader.ts';
import type { StepError } from './ports/step-error.ts';
import type { RenderThread } from './render-thread.ts';

// One conversation, asked for by a message of it, where a sync takes the whole mailbox. Written the
// way a sync writes a thread, under `Picked`, which holds no state: see `get-file.ts`.
export const PICKED_MAILBOX = 'Picked/Mailbox';

export type MailTarget = Exclude<GetTarget, { readonly kind: 'file' | 'local' }>;

export type GetMailDeps = {
  readonly reader: Pick<MailReader, 'messageOfLink' | 'conversationOf' | 'conversationsOfInternetMessageId' | 'conversation' | 'messageHeaders'>;
  readonly renderThread: RenderThread;
  // Where the picked threads are written, which is where `renderThread` was built to write.
  readonly mailboxRoot: string;
};

export type GetMailInput = { readonly target: MailTarget; readonly maxBytes: number };

export type GetMail = (input: GetMailInput) => Promise<Result<Got, StepError>>;

const failed = (step: string, cause: string, message: string): Result<never, StepError> => err({ step, cause, message });

// What was typed, as the id of a message: an address in Outlook on the web names one.
const messageIdOf = async (deps: GetMailDeps, target: Exclude<MailTarget, { readonly kind: 'internet-message-id' }>): Promise<Result<string, StepError>> => {
  if (target.kind === 'mail') return ok(target.id);
  const found = await deps.reader.messageOfLink(target.url);
  return found.ok ? found : failed('resolveAddress', found.error.kind, found.error.message);
};

// Graph answers 404 for an id it does not have, and 400 for an id of the other kind: the id of a
// conversation where the id of a message goes, or an id no conversation has in the conversation filter.
const notThisKind = (error: MailReaderError): boolean => notFound(error) || badRequest(error);

const NOTHING_HAS_IT: Result<never, StepError> = failed('readConversation', 'not-found', 'no mail message and no conversation has this id');

// The conversation a message belongs to. An id no message answers to is tried as the id of a
// conversation, since a listing hands out both and nothing in an id says which it is.
const conversationIdOf = async (deps: GetMailDeps, messageId: string): Promise<Result<string, StepError>> => {
  const found = await deps.reader.conversationOf(messageId);
  if (found.ok) return found;
  return notThisKind(found.error) ? ok(messageId) : failed('findMessage', found.error.kind, found.error.message);
};

// The copies of one mail in one mailbox, one in Sent Items and one in Inbox, carry the same headers,
// from which Exchange makes the conversation. So each copy gives the same thread, and the first one
// is sufficient.
const conversationOfInternetId = async (deps: GetMailDeps, internetMessageId: string): Promise<Result<string, StepError>> => {
  const found = await deps.reader.conversationsOfInternetMessageId(internetMessageId);
  if (!found.ok) return failed('findMessage', found.error.kind, found.error.message);
  const first = found.value[0];
  return first === undefined ? failed('findMessage', 'not-found', 'no mail in this mailbox has this Message-ID') : ok(first);
};

// The conversation that what was typed names.
const conversationOfTarget = async (deps: GetMailDeps, target: MailTarget): Promise<Result<string, StepError>> => {
  if (target.kind === 'internet-message-id') return conversationOfInternetId(deps, target.id);
  const messageId = await messageIdOf(deps, target);
  return messageId.ok ? conversationIdOf(deps, messageId.value) : messageId;
};

// The oldest message of the conversation, which is the one that names its thread.
const oldestOf = async (deps: GetMailDeps, conversationId: string): Promise<Result<MailMessage, StepError>> => {
  const found = await deps.reader.conversation(conversationId);
  if (!found.ok) return notThisKind(found.error) ? NOTHING_HAS_IT : failed('readConversation', found.error.kind, found.error.message);
  const oldest = inReceivedOrder(found.value)[0];
  return oldest === undefined ? NOTHING_HAS_IT : ok(oldest);
};

// A file of the thread whose write failed: on Windows, mostly a path too long, which the reason
// says with the path and its length. A file that failed for another reason is said in the thread.
const WRITE_FAILED = 'write-failed:';

// The note is written after the files of the thread, so it can land while a file under it did not.
// A get answers for the whole conversation, so a file it could not write fails it.
const unwritten = (note: string, filesFailed: ReadonlyArray<ReportEntry>): Result<Got, StepError> => {
  const lost = filesFailed.filter((entry) => entry.reason.startsWith(WRITE_FAILED));
  if (lost.length === 0) return ok({ path: note });
  const named = lost.map((entry) => `${entry.path}: ${entry.reason}`).join('; ');
  return failed('writeThread', 'write-failed', `the thread is at ${note}, but these files of it could not be written: ${named}`);
};

// The thread is named from the oldest message, as a sync names it: a reply carries a later time, and
// read from one the same conversation would land in a second place.
const write = async (deps: GetMailDeps, input: GetMailInput, conversationId: string, oldest: MailMessage): Promise<Result<Got, StepError>> => {
  const headers = await deps.reader.messageHeaders(oldest.id);
  if (!headers.ok) return failed('findThread', headers.error.kind, headers.error.message);
  const root = rootMessageId(headers.value, oldest.id);
  const written = await deps.renderThread({
    threadId: threadIdOf(root),
    label: bareSubject(oldest.subject),
    conversationIds: [conversationId],
    root,
    folder: '',
    maxBytes: input.maxBytes,
    linked: {},
    attachments: {},
  });
  if (!written.ok) return failed('writeThread', written.error.kind, written.error.message);
  if (written.value.kind === 'empty') return failed('writeThread', 'empty', 'the conversation holds no message to write');
  return unwritten(`${deps.mailboxRoot}/${written.value.thread.record.file}`, written.value.thread.filesFailed);
};

export const createGetMail =
  (deps: GetMailDeps): GetMail =>
  async (input) => {
    const conversationId = await conversationOfTarget(deps, input.target);
    if (!conversationId.ok) return conversationId;
    const oldest = await oldestOf(deps, conversationId.value);
    return oldest.ok ? write(deps, input, conversationId.value, oldest.value) : oldest;
  };
