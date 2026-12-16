/**
 * Drafts: read one, change one, send one.
 *
 * All three take the DRAFT id (the "r…" id listDrafts returns), not the message id.
 * A draft's message id changes every time the draft is saved, so it is no handle at all.
 *
 * sendDraft is outbound mail. The draft-only-email policy blocks it whatever its params
 * say (safety.ts). Without that, "save a draft, then send the draft" would walk straight
 * around a policy whose whole job is to stop the agent sending.
 */
import { call, upload } from '../../google/client.js';
import { requireString } from '../../server/handlers/validate.js';
import {
  extractAttachments, formatEmailDetail,
  type EmailBodyFormat, type HandlerResponse,
} from '../../server/formatting/markdown.js';
import { buildMimeMessage, type MimeAttachment } from './mime.js';
import { loadAttachments } from './mail.js';

type Payload = Record<string, unknown>;
type Header = { name: string; value: string };

const headerOf = (headers: Header[], name: string): string =>
  headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

/** The decoded text of the first part with this MIME type, or undefined. */
function partText(payload: Payload, mimeType: string): string | undefined {
  const body = payload.body as { data?: string } | undefined;
  if (String(payload.mimeType ?? '') === mimeType && body?.data && !payload.filename) {
    return Buffer.from(body.data, 'base64url').toString('utf-8');
  }
  for (const part of (payload.parts ?? []) as Payload[]) {
    const found = partText(part, mimeType);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Read a draft in full: its message, headers and parts. */
async function fetchDraft(draftId: string, account: string): Promise<{ message: Payload; payload: Payload }> {
  const data = await call('gmail', 'users.drafts.get',
    { userId: 'me', id: draftId, format: 'full' }, { account }) as Payload;
  const message = (data.message ?? {}) as Payload;
  return { message, payload: (message.payload ?? {}) as Payload };
}

const given = (v: unknown): boolean => v !== undefined && v !== null;

/** getDraft. The draft's message, rendered like `read`, with the draft id on top. */
export async function handleGetDraft(params: Record<string, unknown>, account: string): Promise<HandlerResponse> {
  const draftId = requireString(params, 'draftId');
  const { message } = await fetchDraft(draftId, account);
  const bodyFormat = (params.bodyFormat as EmailBodyFormat | undefined) ?? 'plain';
  const detail = formatEmailDetail(message, { bodyFormat });
  // The thread id lets a caller confirm that a reply draft is in the right thread.
  const ids = `**Draft ID:** ${draftId}\n**Message ID:** ${String(message.id ?? '')}` +
    `\n**Thread ID:** ${String(message.threadId ?? '')}`;
  return {
    text: `${ids}\n\n${detail.text}`,
    refs: {
      ...detail.refs,
      draftId,
      messageId: String(message.id ?? ''),
      threadId: String(message.threadId ?? ''),
    },
  };
}

/**
 * updateDraft. Change some fields of a draft and keep the rest.
 *
 * Gmail's drafts.update REPLACES the whole message, so every field the caller leaves
 * out is read from the draft and written back: recipients, subject, sender, body, the
 * In-Reply-To and References headers that keep a reply in its thread, and the
 * attachments. `attachments` replaces the attached files when given; an empty string
 * removes them.
 */
export async function handleUpdateDraft(params: Record<string, unknown>, account: string): Promise<HandlerResponse> {
  const draftId = requireString(params, 'draftId');
  const fields = ['to', 'cc', 'bcc', 'subject', 'body', 'from', 'html', 'attachments'];
  if (!fields.some((f) => given(params[f]))) {
    throw new Error(`updateDraft requires at least one field to change: ${fields.join(', ')}`);
  }

  const { message, payload } = await fetchDraft(draftId, account);
  const headers = (payload.headers ?? []) as Header[];
  const pick = (name: string, header: string): string =>
    given(params[name]) ? String(params[name]) : headerOf(headers, header);

  // Body: the caller's, or the draft's own. A draft with an HTML part keeps it as HTML.
  let body: string;
  let html: boolean;
  if (given(params.body)) {
    body = String(params.body);
    html = params.html === true || params.html === 'true';
  } else {
    const htmlText = partText(payload, 'text/html');
    const plainText = partText(payload, 'text/plain');
    html = given(params.html) ? (params.html === true || params.html === 'true') : htmlText !== undefined;
    body = (html ? htmlText ?? plainText : plainText ?? htmlText) ?? '';
  }

  // Attachments: the caller's list replaces them; otherwise the draft keeps its own.
  let attachments: MimeAttachment[];
  if (given(params.attachments)) {
    const names = String(params.attachments).split(',').map((s) => s.trim()).filter(Boolean);
    attachments = names.length ? await loadAttachments(names) : [];
  } else {
    const existing = Array.isArray(payload.parts) ? extractAttachments(payload.parts as unknown[]) : [];
    attachments = await Promise.all(existing.map(async (a) => {
      const data = await call('gmail', 'users.messages.attachments.get',
        { userId: 'me', messageId: String(message.id ?? ''), id: a.attachmentId }, { account }) as { data?: string };
      return {
        filename: a.filename,
        contentType: a.mimeType || 'application/octet-stream',
        data: Buffer.from(data.data ?? '', 'base64url'),
      };
    }));
  }

  const mime = buildMimeMessage({
    to: pick('to', 'To'),
    cc: pick('cc', 'Cc') || undefined,
    bcc: pick('bcc', 'Bcc') || undefined,
    subject: pick('subject', 'Subject'),
    from: pick('from', 'From') || undefined,
    body, html, attachments,
    inReplyTo: headerOf(headers, 'In-Reply-To') || undefined,
    references: headerOf(headers, 'References') || undefined,
  });

  const threadId = message.threadId ? String(message.threadId) : undefined;
  const data = await upload('gmail', 'users.drafts.update', { userId: 'me', id: draftId }, {
    account,
    media: mime,
    contentType: 'message/rfc822',
    metadata: { id: draftId, ...(threadId ? { message: { threadId } } : {}) },
  }) as Payload;

  if (typeof data?.id !== 'string' || data.id === '') {
    throw new Error(`Gmail accepted the draft update but returned no draft id, so the change cannot be confirmed. Check the draft with getDraft.`);
  }

  const changed = fields.filter((f) => given(params[f]));
  return {
    text: `Draft updated.\n\n**Draft ID:** ${data.id}\n**Fields changed:** ${changed.join(', ')}` +
      (attachments.length ? `\n**Attachments:** ${attachments.map((a) => a.filename).join(', ')}` : ''),
    refs: { id: data.id, draftId: data.id, changed, attachments: attachments.map((a) => a.filename), isDraft: true },
  };
}

/** sendDraft. Send a saved draft to the recipients in its own To, Cc and Bcc headers. */
export async function handleSendDraft(params: Record<string, unknown>, account: string): Promise<HandlerResponse> {
  const draftId = requireString(params, 'draftId');
  const data = await call('gmail', 'users.drafts.send', { userId: 'me', id: draftId }, { account }) as Payload;

  // As in mail.ts deliver(): the message id is the only evidence the send happened.
  if (typeof data?.id !== 'string' || data.id === '') {
    throw new Error(
      `Gmail accepted the send request for draft ${draftId} but returned no message id, so whether it ` +
      'was sent cannot be confirmed. Check Sent before retrying. Retrying may deliver it twice.',
    );
  }
  return {
    text: `Draft sent.\n\n**Draft ID:** ${draftId}\n**Message ID:** ${data.id}`,
    refs: { id: data.id, messageId: data.id, threadId: data.threadId, draftId },
  };
}
