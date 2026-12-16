import { beforeEach, describe, expect, it, vi, type MockedFunction } from 'vitest';

// The reply and replyAll results must show the new message's threadId and the
// original's threadId, so a caller can confirm the reply threaded without
// opening Gmail. Only the Google client is mocked.
vi.mock('../../google/client.js');
vi.mock('../../server/handler.js', () => ({
  advanceEpoch: vi.fn(() => 1),
  getEpoch: vi.fn(() => 1),
}));

import { call, upload } from '../../google/client.js';
import { loadManifest, generateHandler } from '../../factory/generator.js';
import { patches } from '../../factory/patches.js';

const mockCall = call as MockedFunction<typeof call>;
const mockUpload = upload as MockedFunction<typeof upload>;

const gmail = () => generateHandler(loadManifest().services.gmail, patches.gmail);

const original = {
  id: 'msg-1',
  threadId: 'thread-1',
  payload: {
    mimeType: 'text/plain',
    headers: [
      { name: 'Message-ID', value: '<orig@mail.test>' },
      { name: 'Subject', value: 'Budget' },
      { name: 'From', value: 'alice@t.com' },
      { name: 'To', value: 'u@t.com' },
    ],
    body: { data: Buffer.from('original body', 'utf-8').toString('base64url') },
  },
};

const base = { email: 'u@t.com', messageId: 'msg-1', body: 'thanks' };

beforeEach(() => {
  mockCall.mockReset();
  mockUpload.mockReset();
  mockCall.mockResolvedValue(original);
});

describe('reply results show both thread ids', () => {
  it.each(['reply', 'replyAll'])('%s draft: thread ids match and are shown', async (operation) => {
    mockUpload.mockResolvedValue({ id: 'r-1', message: { id: 'm-2', threadId: 'thread-1' } });

    const result = await gmail()({ ...base, operation, draft: true }, 'u@t.com');

    expect(result.refs).toMatchObject({
      draftId: 'r-1', draftMessageId: 'm-2', threadId: 'thread-1',
      originalThreadId: 'thread-1', threaded: true, isDraft: true,
    });
    expect(result.text).toContain('**Thread ID:** thread-1');
    expect(result.text).toContain('**Original thread ID:** thread-1');
    expect(result.text).toContain('**Threaded:** yes');
  });

  it.each(['reply', 'replyAll'])('%s sent: thread ids match and are shown', async (operation) => {
    mockUpload.mockResolvedValue({ id: 'm-3', threadId: 'thread-1' });

    const result = await gmail()({ ...base, operation }, 'u@t.com');

    expect(result.refs).toMatchObject({ id: 'm-3', threadId: 'thread-1', originalThreadId: 'thread-1', threaded: true });
    expect(result.text).toContain('**Threaded:** yes');
  });

  it('a different thread id is reported as not confirmed', async () => {
    mockUpload.mockResolvedValue({ id: 'r-1', message: { id: 'm-2', threadId: 'thread-OTHER' } });

    const result = await gmail()({ ...base, operation: 'reply', draft: true }, 'u@t.com');

    expect(result.refs).toMatchObject({ threadId: 'thread-OTHER', originalThreadId: 'thread-1', threaded: false });
    expect(result.text).toContain('**Threaded:** NOT CONFIRMED');
  });
});
