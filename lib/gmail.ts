// Gmail API transport: send as the signed-in Google account, and read guests' replies
// from its inbox. Needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GMAIL_REFRESH_TOKEN
// (scopes gmail.send + gmail.readonly). Only used when MAIL_DRIVER=gmail.

const apiBase = () => process.env.GMAIL_API_BASE || "https://gmail.googleapis.com";
const tokenUrl = () => process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";

export function gmailConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN);
}

let token: { value: string; until: number } | null = null;
let account: string | null = null;

export function resetGmailForTests() {
  token = null;
  account = null;
}

async function accessToken(): Promise<string> {
  if (token && Date.now() < token.until) return token.value;
  const res = await fetch(tokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      refresh_token: process.env.GMAIL_REFRESH_TOKEN ?? "",
      grant_type: "refresh_token",
    }).toString(),
  });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !j.access_token) {
    throw new Error(`Google sign-in failed: ${j.error ?? res.status}${j.error_description ? ` (${j.error_description})` : ""}`);
  }
  token = { value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in ?? 3600) - 120) * 1000 };
  return token.value;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(apiBase() + "/gmail/v1/users/me" + path, {
    ...init,
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: { code?: number; message?: string } };
  if (!res.ok) throw new Error(`Gmail ${res.status}: ${j.error?.message ?? "request failed"}`);
  return j;
}

/** The Gmail address the refresh token belongs to. */
export async function gmailAccount(): Promise<string> {
  account ??= (await api<{ emailAddress: string }>("/profile")).emailAddress;
  return account;
}

// ---------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);

export interface GmailOut {
  to: string;
  subject: string;
  text: string;
  fromName?: string;
  messageId: string; // RFC 2822 Message-ID, with angle brackets
  inReplyTo?: string | null; // Message-ID of the earlier mail in this guest's thread
  threadId?: string | null; // Gmail thread to file it under (only when the subject matches)
}

export function buildRaw(m: GmailOut, from: string): string {
  const headers = [
    `From: ${m.fromName ? `${encodeHeader(m.fromName)} <${from}>` : from}`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Message-ID: ${m.messageId}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  const body = Buffer.from(m.text).toString("base64").replace(/.{76}/g, "$&\r\n");
  return b64url(headers.join("\r\n") + "\r\n\r\n" + body);
}

export async function gmailSend(m: GmailOut): Promise<{ id: string; threadId: string }> {
  const raw = buildRaw(m, await gmailAccount());
  return api<{ id: string; threadId: string }>("/messages/send", {
    method: "POST",
    body: JSON.stringify(m.threadId ? { raw, threadId: m.threadId } : { raw }),
  });
}

// ---------------------------------------------------------------------------
// reading replies
// ---------------------------------------------------------------------------

export interface InboxRef {
  id: string;
  threadId: string;
}

/** Recent inbox message ids. Only ids and thread ids: nothing is read here. */
export async function listRecentInbox(max = 100): Promise<InboxRef[]> {
  const qs = new URLSearchParams({ q: "in:inbox newer_than:3d", maxResults: String(max) });
  const j = await api<{ messages?: InboxRef[] }>(`/messages?${qs}`);
  return j.messages ?? [];
}

interface Part {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: Part[];
}
export interface InboxMessage {
  id: string;
  threadId: string;
  internalDate: number;
  from: string; // bare address, lower case
  inReplyTo: string[]; // Message-IDs from In-Reply-To and References
  auto: boolean; // an out-of-office or other automatic reply
  text: string; // the new text, quoted history removed
}

const unb64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

function findBody(p: Part, mime: string): string | null {
  if (p.mimeType === mime && p.body?.data) return unb64url(p.body.data);
  for (const c of p.parts ?? []) {
    const hit = findBody(c, mime);
    if (hit) return hit;
  }
  return null;
}

const htmlToText = (h: string) =>
  h
    .replace(/<(br|\/p|\/div)\s*\/?>/gi, "\n")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');

/** Keep only what the guest wrote: drop the quoted earlier mail and signatures' separators. */
export function stripQuoted(text: string): string {
  let t = text.replace(/\r\n/g, "\n");
  const cuts = [
    /^On [\s\S]{0,300}?wrote:\s*$/m, // Gmail, Apple Mail
    /^-{2,}\s*Original Message\s*-{2,}/im, // Outlook
    /^_{5,}\s*$/m, // Outlook web separator
    /^From: .+$\n^(Sent|Date): /m,
  ];
  for (const re of cuts) {
    const m = re.exec(t);
    if (m) t = t.slice(0, m.index);
  }
  return t
    .split("\n")
    .filter((l) => !l.startsWith(">"))
    .join("\n")
    .trim();
}

export async function getInboxMessage(id: string): Promise<InboxMessage> {
  const j = await api<{ id: string; threadId: string; internalDate: string; payload: Part }>(`/messages/${id}?format=full`);
  const header = (n: string) => j.payload.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";
  const from = header("from");
  const inReplyTo = [...new Set(`${header("in-reply-to")} ${header("references")}`.match(/<[^>\s]+>/g) ?? [])];
  const addr = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  const plain = findBody(j.payload, "text/plain");
  const html = plain ? null : findBody(j.payload, "text/html");
  const text = stripQuoted(plain ?? (html ? htmlToText(html) : ""));
  const auto = /^auto-/i.test(header("auto-submitted")) || /^(auto_reply|bulk|junk)$/i.test(header("precedence")) || !!header("x-autoreply");
  return { id: j.id, threadId: j.threadId, internalDate: Number(j.internalDate), from: addr, inReplyTo, auto, text };
}

/** The Message-ID Gmail actually stored for a sent message (it can replace the one we set). */
export async function storedMessageId(id: string): Promise<string | null> {
  const j = await api<{ payload?: Part }>(`/messages/${id}?format=metadata&metadataHeaders=Message-ID`);
  return j.payload?.headers?.find((h) => h.name.toLowerCase() === "message-id")?.value ?? null;
}
