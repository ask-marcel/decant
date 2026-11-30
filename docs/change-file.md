# The change file of a run

This document is the contract of `kb/_runs/<stamp>/changes.jsonl`. A caller reads it to know what
each run changed. Each source that writes rows obeys this document. If you add a field or a value,
change this document in the same commit.

## When decant writes the file

- decant writes one file for each run that changed one item or more. The run can be `update`, a
  named run (for example `decant --mailbox`), or a sync from the picker.
- A run that changed no item writes no file.
- A dry run writes no file.
- A run that stopped before the end writes the rows of the sources that got to the end before the
  stop.
- A source that stops in the middle gives no rows for that run. For the mailbox, this occurs only
  when decant cannot save the state file. If the process is killed, the rows of the run are lost.
  The state of the source moved on, so the next run does not give these rows again.
- `decant get` writes no change file.

After the file, decant prints one line on stdout:

```text
changes: <absolute path of changes.jsonl>
```

The summaries of the sources also go to stdout. Thus find the line by its start, `changes: `. The
progress bar and the logs go to stderr.

## The folder name

The folder of a run is `kb/_runs/<stamp>/`.

- `<stamp>` is the start time of the run in UTC, in ISO 8601 with milliseconds, with each `:`
  changed to `-`. Example: the run that started at `2026-11-17T09:00:02.123Z` writes
  `kb/_runs/2026-11-17T09-00-02.123Z/changes.jsonl`.
- All stamps have the same length. Thus a text sort of the folder names is a sort by time.
- The `run` field of each row is the same time with the `:`.
- To compare a folder with a cursor that is an ISO time, change each `:` of the cursor to `-`, and
  compare the two texts. Or compare the cursor with the `run` field.
- The same start time is in `last_run` of `kb/.last-update.json` (see below).

## Retention

At the end of each run that is not a dry run, decant deletes each folder in `kb/_runs/` whose stamp
is more than N days before the start of the run. A run with no row also does this. The option
`--keep-runs <days>` sets N. The default is 7. decant does not touch a folder whose name is not a
stamp. A folder that decant cannot delete stays, and the next run tries again.

## The row

The file has one JSON object on each line, and a line break after the last line. The rows of a
source come in the order that the sources ran.

### Common fields

Each row has all these fields. A field with no value is `null`.

| Field | Type | Value |
|---|---|---|
| `run` | text | The start time of the run, UTC ISO 8601 with milliseconds. |
| `source_kind` | text | `mailbox`, `calendar`, `people`, `chats`, `site`, `group`, `todo`, `team`, `notebook`, `lists` or `plan`. |
| `source` | text | The name of the source, as the summary line shows it. |
| `key` | text | The stable id of the item in its source. `source_kind`, `source` and `key` together identify one item. The key does not change when the item moves. |
| `kind` | text | `added`, `updated`, `moved`, `removed` or `pruned`. |
| `what` | list of text | What changed. See the table of values. Empty when the kind says all. |
| `who` | text | `me`: the signed-in user made the change. `other`: a different person made it. `unknown`: the source does not tell. |
| `when` | text or null | The time of the change in Microsoft 365, not the time of the sync. `null` when the source does not give it. |
| `path` | text or null | The note of the item now, relative to `kb/`, with `/`. For `removed`, the note before the removal. |
| `previous_path` | text or null | The note before this run, when the path changed. |
| `archive_path` | text or null | Where the earlier note went under `kb/_archive/`, relative to `kb/`. |

### Values of `kind`

| Value | Meaning |
|---|---|
| `added` | The item is new in `kb/`. |
| `updated` | The item changed. `what` tells what. |
| `moved` | Only the place of the item changed: its folder at the source, or its path in `kb/`. |
| `removed` | The item is gone at the source. Its note went to `kb/_archive/`. |
| `pruned` | `decant prune` deleted the item because it had no activity for N days. A caller that only follows the sources can ignore these rows. |

### Values of `what`

| Value | Meaning |
|---|---|
| `new_message` | One or more new messages in a conversation. |
| `removed_message` | One or more messages of a conversation are gone. |
| `folder` | One or more messages are in a different mail folder. |
| `flag` | A follow-up flag changed. |
| `category` | The categories changed. |
| `importance` | The importance changed. |
| `read` | The read state changed. |
| `draft_body` | The text of a draft changed. |
| `status` | The status of a task or an event changed. |
| `due` | The due date of a task changed. |
| `reply` | A reply to a post or a message. |
| `content` | The content of a file, a page or an item changed. |

A source uses only the values that apply to it. A new value goes in this table first.

### Fields of one kind of source

A row has these fields only when its source writes them. A caller reads a missing field as `null`.

| Field | Sources | Value |
|---|---|---|
| `thread_id` | mailbox | The id of the thread that decant gives. It is the `key` of a thread row. |
| `new_message_ids` | mailbox | The Graph ids of the new messages. |
| `removed_message_ids` | mailbox | The Graph ids of the messages that are gone. |
| `folder` | mailbox | The mail folder of the newest message of the thread. |
| `previous_folder` | mailbox | The mail folder of the newest message before this run, when it changed. Else `null`. |

## The mailbox rows

The mailbox gives one row for each thread that a run writes. decant compares the thread before the
write with the thread after the write.

- `key` and `thread_id` are the id of the thread. It comes from the root message, so it does not
  change when a mail moves.
- The stable key of a mail is its `internetMessageId` (the RFC `Message-ID`). It stays the same
  when the mail moves, and Graph gives the mail a new id. The function `mailKey`
  (`src/domain/message-record.ts`) is the one place that reads this key. Each row, note and index
  that names a mail by its key uses it.
- decant pairs a message before and after by its Graph id, or by its `mailKey`. Thus a mail that
  moved is not a new message and a removed message. A thread that decant wrote before it recorded
  its messages has no key to pair. In such a thread, a mail that moved is one new id and one
  removed id.
- `added`: a thread that is new in `kb/`. All its messages are in `new_message_ids`.
- `removed`: no message of the thread is left. The note went to `kb/_archive/<day>/Mailbox/...`.
- `moved`: the only change is the folder of one or more messages.
- `updated`: all other changes. `what` holds `new_message`, `removed_message`, `folder`, `flag`,
  `category` and `importance`, as they apply.
- `who`: `me` when each new message is a draft or comes from one of your addresses (the letter case
  does not count). `other` when one or more new messages come from a different person. `unknown`
  when there is no new message, because Graph does not tell who moved, marked or deleted a mail.
- `when`: the received time of the newest new message. `null` when there is no new message.
- No row: a thread that decant could not write, and a thread that decant wrote again with no change
  to its messages (for example, a file that a later run got).

### What the mailbox does not give yet

These items come in a later version. The contract above does not change for them.

- A change of the read state gives no row. Later: `what: ["read"]`.
- An edited draft gives no row, because the draft keeps its id. Later: `what: ["draft_body"]`.
- A move is a thread row. Later, one row for each mail that moved, with `kind: moved` and the
  `mailKey` of the mail as its `key`. A thread row keeps the `thread_id` as its `key`.
- `when` is `null` for a change of marks or folder. Later: the last change time of the message.

## How a source adds its rows

1. Build a `Change` (`src/domain/change-row.ts`) for each item that the run wrote. Do not fill `run`.
   The writer adds it.
2. Put the rows in the `changes` field of the `SourceRun` that the source gives back.
3. Give a row only for an item whose write is saved in the state of the source. A source that
   stops in the middle gives back no `SourceRun`, so its rows are lost.
4. Give no rows for a dry run.
5. Write a test for each kind of row at the primary port of the source.

The writer (`src/use-cases/write-change-file.ts`) collects the rows of all sources and writes the
file. `src/use-cases/update-when-stale.ts` calls it at the end of each run.

## `kb/.last-update.json`

| Field | Value |
|---|---|
| `at` | The start time of the last `update` that got to the end. `--max-age` reads only this field. |
| `last_run` | The start time of the last run that got to the end: an `update`, a named run, or a sync from the picker that ran one source or more. |

A named run keeps the `at` of the last full update. Thus a named run does not make a later
`update --max-age` skip the sources that the named run did not sync.
