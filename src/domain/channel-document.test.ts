import { describe, expect, it } from 'bun:test';
import { renderPostDocument } from './channel-document.ts';
import type { ChannelPost } from './channel-post.ts';

const post: ChannelPost = {
  id: '1757491200000',
  subject: 'Venue for the offsite',
  author: 'Jane Doe',
  created: '2026-09-10T08:00:00Z',
  lastModified: '2026-09-10T09:30:00Z',
  deleted: false,
  webUrl: 'https://teams.microsoft.com/l/message/19%3Aabc%40thread.tacv2/1757491200000',
  preview: 'Three options, see below.',
};

const MARKDOWN = [
  '### 2026-09-10 08:00 · Jane Doe',
  '',
  '**Venue for the offsite**',
  '',
  'Three options, see below.',
  '',
  '> **Dana Farrow · 2026-09-10 09:30**',
  '> The second one.',
  '',
].join('\n');

describe('writing one channel post and its replies as a document', () => {
  it('a post opens with where it came from, then carries the thread exactly as the library rendered it', () => {
    expect(
      renderPostDocument({
        post,
        team: 'Northwind Leadership',
        teamId: 'team-1',
        channel: 'General',
        channelId: '19:gen@thread.tacv2',
        markdown: MARKDOWN,
        syncedAt: '2026-09-11T14:00:00Z',
      })
    ).toBe(
      [
        '---',
        'source: https://teams.microsoft.com/l/message/19%3Aabc%40thread.tacv2/1757491200000',
        'team: Northwind Leadership',
        'channel: General',
        'subject: Venue for the offsite',
        'author: Jane Doe',
        'created: "2026-09-10T08:00:00Z"',
        'last_modified: "2026-09-10T09:30:00Z"',
        'team_id: team-1',
        'channel_id: "19:gen@thread.tacv2"',
        'post_id: "1757491200000"',
        'synced_at: "2026-09-11T14:00:00Z"',
        '---',
        '',
        '### 2026-09-10 08:00 · Jane Doe',
        '',
        '**Venue for the offsite**',
        '',
        'Three options, see below.',
        '',
        '> **Dana Farrow · 2026-09-10 09:30**',
        '> The second one.',
        '',
      ].join('\n')
    );
  });

  it('a post with no subject and no address says so by leaving those lines out, and a source in words stands in for the link', () => {
    const written = renderPostDocument({
      post: { ...post, subject: '', webUrl: '' },
      team: 'T',
      teamId: 't',
      channel: 'General',
      channelId: 'c',
      markdown: 'body',
      syncedAt: 'now',
    });

    expect(written).not.toContain('subject:');
    expect(written).toContain('source: Teams channel - T - General');
  });

  it('a post read with its replies names the replies a reader sees by their ids, oldest first, and leaves a deleted one out', () => {
    const message = (id: string, deleted = false): NonNullable<ChannelPost['messages']>[number] => ({ id, modified: '', edited: '', deleted, writerId: '' });
    const messages = [message(post.id), message('r1'), message('r2', true), message('r3')];
    const written = renderPostDocument({ post: { ...post, messages }, team: 'T', teamId: 't', channel: 'General', channelId: 'c', markdown: 'body', syncedAt: 'now' });

    expect(written).toContain('reply_ids:\n  - r1\n  - r3\n');
  });
});
