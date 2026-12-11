// In-memory stand-in for the Google token endpoint and the Gmail API, for unit tests.
// It keeps one mailbox (the signed-in account): what the agent sends, and what guests reply.

export const GMAIL_BASE = "http://fake-gmail.local";
export const TOKEN_URL = "http://fake-google.local/token";
export const ME = "host.account@gmail.test";

interface Stored {
  id: string;
  threadId: string;
  labels: string[];
  internalDate: number;
  headers: Record<string, string>; // lower-case names
  text: string;
  html?: string;
}

const unb64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
const b64url = (s: string) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

function decodeHeader(v: string) {
  return v.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8"));
}

export class FakeGmail {
  messages: Stored[] = []; // newest last
  sent: { to: string; subject: string; rawSubject: string; text: string; headers: Record<string, string>; threadIdAsked: string | null }[] = [];
  tokenCalls = 0;
  /** Gmail sometimes replaces the Message-ID; mimic that so the agent must read the stored one. */
  rewriteMessageId = true;
  /** Put every sent mail in one thread, as Gmail can do for identical subjects. */
  oneThread = false;
  failList = false;
  /** Fail this many single-message reads with a 503 (a temporary Gmail error). */
  failGets = 0;
  /** Make each send take this long, so concurrent outbox flushes overlap. */
  sendDelayMs = 0;
  /** Answer the next sends with these errors, one per send, before sending normally again. */
  failSends: { status: number; message: string }[] = [];
  sendAttempts = 0;
  private seq = 0;

  private nextId() {
    return (++this.seq).toString(16).padStart(8, "0");
  }

  handler = async (url: string, init?: RequestInit): Promise<Response | null> => {
    if (url === TOKEN_URL) {
      this.tokenCalls++;
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("refresh_token") !== "test-refresh") return json({ error: "invalid_grant" }, 400);
      return json({ access_token: "at-" + this.tokenCalls, expires_in: 3599 });
    }
    if (!url.startsWith(GMAIL_BASE)) return null;
    const auth = new Headers(init?.headers).get("authorization");
    if (!auth?.startsWith("Bearer at-")) return json({ error: { message: "unauthenticated" } }, 401);
    const u = new URL(url);
    const path = u.pathname.replace("/gmail/v1/users/me", "");
    if (path === "/profile") return json({ emailAddress: ME });
    if (path === "/messages/send" && init?.method === "POST") {
      if (this.sendDelayMs) await new Promise((r) => setTimeout(r, this.sendDelayMs));
      this.sendAttempts++;
      const f = this.failSends.shift();
      if (f) return json({ error: { code: f.status, message: f.message } }, f.status);
      return this.send(JSON.parse(String(init.body)));
    }
    if (path === "/messages") {
      if (this.failList) return json({ error: { message: "backend error" } }, 500);
      const inbox = this.messages.filter((m) => m.labels.includes("INBOX")).reverse();
      return json({ messages: inbox.map((m) => ({ id: m.id, threadId: m.threadId })) });
    }
    const one = path.match(/^\/messages\/([0-9a-f]+)$/);
    if (one) {
      if (this.failGets > 0 && u.searchParams.get("format") === "full") {
        this.failGets--;
        return json({ error: { message: "backend unavailable" } }, 503);
      }
      const m = this.messages.find((x) => x.id === one[1]);
      if (!m) return json({ error: { message: "not found" } }, 404);
      const headers = Object.entries(m.headers).map(([name, value]) => ({ name, value }));
      if (u.searchParams.get("format") === "metadata") return json({ id: m.id, threadId: m.threadId, payload: { headers } });
      const parts = [{ mimeType: "text/plain", body: { data: b64url(m.text) } }];
      if (m.html) parts.push({ mimeType: "text/html", body: { data: b64url(m.html) } });
      const payload = m.html && !m.text ? { mimeType: "multipart/alternative", headers, parts: parts.slice(1) } : { mimeType: "multipart/alternative", headers, parts };
      return json({ id: m.id, threadId: m.threadId, internalDate: String(m.internalDate), payload });
    }
    return json({ error: { message: "unknown route " + path } }, 404);
  };

  private send(body: { raw: string; threadId?: string }) {
    const raw = unb64url(body.raw);
    const [head, rest] = raw.split("\r\n\r\n");
    const headers: Record<string, string> = {};
    for (const line of head.split("\r\n")) {
      const i = line.indexOf(":");
      headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
    }
    const text = Buffer.from(rest.replace(/\r\n/g, ""), "base64").toString("utf8");
    const id = this.nextId();
    const threadId = body.threadId ?? (this.oneThread ? "t-shared" : "t-" + id);
    if (this.rewriteMessageId) headers["message-id"] = `<CA${id}@mail.gmail.test>`;
    const to = headers["to"];
    // Mail to yourself lands in your own inbox too, under the same id.
    this.messages.push({ id, threadId, labels: to === ME ? ["SENT", "INBOX"] : ["SENT"], internalDate: Date.now(), headers, text });
    this.sent.push({ to, subject: decodeHeader(headers["subject"]), rawSubject: headers["subject"], text, headers, threadIdAsked: body.threadId ?? null });
    return json({ id, threadId, labelIds: ["SENT"] });
  }

  /** A reply arriving in the inbox, answering one of the sent mails. */
  reply(o: { to: { id: string }; from: string; text: string; html?: string; extraHeaders?: Record<string, string>; inReplyTo?: string | null; at?: number }) {
    const orig = this.messages.find((m) => m.id === o.to.id)!;
    const id = this.nextId();
    const irt = o.inReplyTo === undefined ? orig.headers["message-id"] : o.inReplyTo;
    this.messages.push({
      id,
      threadId: orig.threadId,
      labels: ["INBOX"],
      internalDate: o.at ?? Date.now(),
      headers: { from: o.from, subject: "Re: " + decodeHeader(orig.headers["subject"]), ...(irt ? { "in-reply-to": irt, references: irt } : {}), ...(o.extraHeaders ?? {}) },
      text: o.text,
      html: o.html,
    });
    return id;
  }

  sentTo(addr: string) {
    return this.messages.filter((m) => m.labels.includes("SENT") && m.headers["to"] === addr);
  }
  sentFor(guestId: string) {
    return this.messages.filter((m) => m.labels.includes("SENT") && m.text.includes(`| guest ${guestId} |`));
  }
}

export function useFakeGmailEnv(o: { live?: boolean } = {}) {
  process.env.MAIL_DRIVER = "gmail";
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GMAIL_REFRESH_TOKEN = "test-refresh";
  process.env.GMAIL_API_BASE = GMAIL_BASE;
  process.env.GOOGLE_TOKEN_URL = TOKEN_URL;
  process.env.GMAIL_POLL_SECONDS = "0";
  if (o.live) process.env.MAIL_LIVE = "1";
  else delete process.env.MAIL_LIVE;
}

export function clearGmailEnv() {
  for (const k of ["MAIL_DRIVER", "MAIL_LIVE", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "GMAIL_API_BASE", "GOOGLE_TOKEN_URL", "GMAIL_POLL_SECONDS"]) {
    delete process.env[k];
  }
}
