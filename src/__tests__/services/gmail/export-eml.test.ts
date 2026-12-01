/**
 * Tests for the gmail `exportEml` custom handler. It asks Gmail for the raw
 * RFC 822 message and writes the decoded bytes, unchanged, to a .eml file in
 * the workspace.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../google/client.js');
import { mockCall } from '../../server/handlers/__mocks__/client.js';

const tmpWorkspace = path.join(os.tmpdir(), `gws-test-gmail-export-eml-${Date.now()}`);
vi.mock('../../../executor/workspace.js', () => ({
  ensureWorkspaceDir: vi.fn(async () => ({ path: tmpWorkspace, valid: true })),
  getWorkspaceDir: vi.fn(() => tmpWorkspace),
  resolveWorkspacePath: vi.fn((filename: string) => path.join(tmpWorkspace, filename)),
  verifyPathSafety: vi.fn(async () => {}),
}));

import { gmailPatch } from '../../../services/gmail/patch.js';

const RAW = Buffer.concat([
  Buffer.from(
    'Date: Thu, 27 Nov 2026 09:15:00 +0000\r\n' +
    'Subject: =?UTF-8?B?WW91ciBvcmRlciDinJM=?=\r\n' +
    ' =?UTF-8?Q?_is_confirmed?=\r\n' +
    'From: Shop <orders@example.com>\r\n' +
    'Content-Type: application/octet-stream\r\n' +
    '\r\n',
    'latin1',
  ),
  // Bytes that are not valid UTF-8, to prove the file is byte-exact.
  Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x0d, 0x0a]),
]);

describe('gmailPatch exportEml handler', () => {
  beforeEach(async () => {
    mockCall.mockReset();
    await fs.rm(tmpWorkspace, { recursive: true, force: true });
    await fs.mkdir(tmpWorkspace, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tmpWorkspace, { recursive: true, force: true });
  });

  it('fetches format raw and writes the decoded bytes unchanged', async () => {
    mockCall.mockResolvedValueOnce({ id: 'msg-1', raw: RAW.toString('base64url') });

    const handler = gmailPatch.customHandlers!.exportEml!;
    const result = await handler({ messageId: 'msg-1' }, 'user@test.com');

    expect(mockCall).toHaveBeenCalledWith(
      'gmail',
      'users.messages.get',
      expect.objectContaining({ userId: 'me', id: 'msg-1', format: 'raw' }),
      expect.objectContaining({ account: 'user@test.com' }),
    );
    expect(result.refs.filename).toBe('2026-11-27_your-order-is-confirmed.eml');
    expect(result.refs.subject).toBe('Your order ✓ is confirmed');
    expect(result.refs.size).toBe(RAW.length);

    const written = await fs.readFile(String(result.refs.path));
    expect(written.equals(RAW)).toBe(true);
  });

  it('uses outputPath and adds .eml when it is missing', async () => {
    mockCall.mockResolvedValueOnce({ id: 'msg-1', raw: RAW.toString('base64url') });

    const handler = gmailPatch.customHandlers!.exportEml!;
    const result = await handler({ messageId: 'msg-1', outputPath: 'receipts/order-1' }, 'user@test.com');

    expect(result.refs.filename).toBe('receipts/order-1.eml');
    const written = await fs.readFile(path.join(tmpWorkspace, 'receipts/order-1.eml'));
    expect(written.equals(RAW)).toBe(true);
  });

  it('throws when Gmail returns no raw content', async () => {
    mockCall.mockResolvedValueOnce({ id: 'msg-1' });

    const handler = gmailPatch.customHandlers!.exportEml!;
    await expect(handler({ messageId: 'msg-1' }, 'user@test.com')).rejects.toThrow(/no raw content/);
  });
});
