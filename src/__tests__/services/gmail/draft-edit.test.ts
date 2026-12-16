/**
 * getDraft, updateDraft, sendDraft: the draft operations that take a DRAFT id.
 *
 * The bugs this guards against are silent ones: an update that drops the fields the
 * caller left out (Gmail's drafts.update replaces the whole message), a reply draft
 * that falls out of its thread, attachments that vanish on edit, and a send reported
 * as done with no message id to prove it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../google/client.js');
import { mockCall, mockUpload } from '../../server/handlers/__mocks__/client.js';

import { handleGetDraft, handleUpdateDraft, handleSendDraft } from '../../../services/gmail/drafts.js';

const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64url');

/** A reply draft with a plain body and one attachment, as drafts.get (format full) returns it. */
const draft = {
  id: 'r-1',
  message: {
    id: 'm-1',
    threadId: 't-1',
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'me@test.com' },
        { name: 'To', value: 'student@test.com' },
        { name: 'Cc', value: 'parent@test.com' },
        { name: 'Subject', value: 'Re: Lesson' },
        { name: 'In-Reply-To', value: '<orig@mail.test>' },
        { name: 'References', value: '<orig@mail.test>' },
        { name: 'Date', value: 'Tue, 1 Dec 2026 10:00:00 +0000' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: b64('See you Tuesday.') } },
        { mimeType: 'application/pdf', filename: 'homework.pdf', body: { attachmentId: 'att-1', size: 5 } },
      ],
    },
  },
};

/** The rebuilt MIME message the update uploaded, as text. */
function uploadedMime(): { resource: string; params: Record<string, unknown>; text: string; metadata: unknown } {
  expect(mockUpload).toHaveBeenCalledTimes(1);
  const [, resource, params, opts] = mockUpload.mock.calls[0];
  const o = opts as { media: Buffer; metadata: unknown };
  return { resource: resource as string, params: params as Record<string, unknown>, text: o.media.toString('utf-8'), metadata: o.metadata };
}

beforeEach(() => {
  mockCall.mockReset();
  mockUpload.mockReset();
});

describe('getDraft', () => {
  it('reads the draft by its draft id, in full, and shows the draft id', async () => {
    mockCall.mockResolvedValue(draft);
    const result = await handleGetDraft({ draftId: 'r-1' }, 'me@test.com');

    expect(mockCall).toHaveBeenCalledWith('gmail', 'users.drafts.get',
      { userId: 'me', id: 'r-1', format: 'full' }, expect.objectContaining({ account: 'me@test.com' }));
    expect(result.text).toContain('**Draft ID:** r-1');
    expect(result.text).toContain('**Message ID:** m-1');
    expect(result.text).toContain('**Thread ID:** t-1');
    expect(result.text).toContain('student@test.com');
    expect(result.text).toContain('See you Tuesday.');
    expect(result.refs).toMatchObject({ draftId: 'r-1', messageId: 'm-1', threadId: 't-1' });
  });
});

describe('updateDraft', () => {
  it('refuses a call that changes nothing, before calling Google', async () => {
    await expect(handleUpdateDraft({ draftId: 'r-1' }, 'me@test.com')).rejects.toThrow('at least one field');
    expect(mockCall).not.toHaveBeenCalled();
  });

  it('changes the body and keeps everything else: recipients, subject, thread, attachment', async () => {
    mockCall
      .mockResolvedValueOnce(draft)                       // drafts.get
      .mockResolvedValueOnce({ data: b64('%PDF-') });     // attachments.get
    mockUpload.mockResolvedValue({ id: 'r-1', message: { id: 'm-2', threadId: 't-1' } });

    const result = await handleUpdateDraft({ draftId: 'r-1', body: 'See you Wednesday.' }, 'me@test.com');

    expect(mockCall).toHaveBeenNthCalledWith(2, 'gmail', 'users.messages.attachments.get',
      { userId: 'me', messageId: 'm-1', id: 'att-1' }, expect.anything());

    const { resource, params, text, metadata } = uploadedMime();
    expect(resource).toBe('users.drafts.update');
    expect(params).toEqual({ userId: 'me', id: 'r-1' });
    expect(metadata).toEqual({ id: 'r-1', message: { threadId: 't-1' } });
    expect(text).toContain('To: student@test.com');
    expect(text).toContain('Cc: parent@test.com');
    expect(text).toContain('Subject: Re: Lesson');
    expect(text).toContain('In-Reply-To: <orig@mail.test>');
    expect(text).toContain('References: <orig@mail.test>');
    expect(text).toContain('homework.pdf');
    expect(text).not.toContain('See you Tuesday.');
    expect(result.refs).toMatchObject({ draftId: 'r-1', changed: ['body'], attachments: ['homework.pdf'] });
  });

  it('keeps the old body when only a recipient changes', async () => {
    mockCall.mockResolvedValueOnce(draft).mockResolvedValueOnce({ data: b64('%PDF-') });
    mockUpload.mockResolvedValue({ id: 'r-1' });

    await handleUpdateDraft({ draftId: 'r-1', to: 'other@test.com' }, 'me@test.com');

    const { text } = uploadedMime();
    expect(text).toContain('To: other@test.com');
    expect(text).not.toContain('student@test.com');
    // The body is base64 or plain depending on the MIME builder: check either form.
    expect(text.includes('See you Tuesday.') || text.includes(Buffer.from('See you Tuesday.').toString('base64'))).toBe(true);
  });

  it('an empty attachments string removes the attachments without fetching them', async () => {
    mockCall.mockResolvedValueOnce(draft);
    mockUpload.mockResolvedValue({ id: 'r-1' });

    const result = await handleUpdateDraft({ draftId: 'r-1', attachments: '' }, 'me@test.com');

    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(uploadedMime().text).not.toContain('homework.pdf');
    expect(result.refs.attachments).toEqual([]);
  });

  it('refuses to report success when Gmail returns no draft id', async () => {
    mockCall.mockResolvedValueOnce(draft).mockResolvedValueOnce({ data: b64('%PDF-') });
    mockUpload.mockResolvedValue({});
    await expect(handleUpdateDraft({ draftId: 'r-1', subject: 'X' }, 'me@test.com')).rejects.toThrow('no draft id');
  });
});

describe('sendDraft', () => {
  it('sends by draft id and reports the sent message id', async () => {
    mockCall.mockResolvedValue({ id: 'm-9', threadId: 't-1', labelIds: ['SENT'] });
    const result = await handleSendDraft({ draftId: 'r-1' }, 'me@test.com');

    expect(mockCall).toHaveBeenCalledWith('gmail', 'users.drafts.send',
      { userId: 'me', id: 'r-1' }, expect.objectContaining({ account: 'me@test.com' }));
    expect(result.text).toContain('Draft sent.');
    expect(result.refs).toMatchObject({ messageId: 'm-9', threadId: 't-1', draftId: 'r-1' });
  });

  it('does not claim a send it cannot prove', async () => {
    mockCall.mockResolvedValue({});
    await expect(handleSendDraft({ draftId: 'r-1' }, 'me@test.com')).rejects.toThrow('cannot be confirmed');
  });
});
