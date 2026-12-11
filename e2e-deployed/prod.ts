import fs from "node:fs";
import { expect, request as pwRequest, type APIRequestContext } from "@playwright/test";

// Shared by the production suite. Every event id it creates carries the run's stamp, so cleanup can
// find and delete exactly what this run made and nothing else on the live database.

export const STAMP = process.env.SMOKE_STAMP!;
/** A stamped event id, e.g. id("UI") -> "EV-PT-LX3K9A-UI". */
export const id = (tag: string) => `EV-PT-${STAMP}-${tag}`;
export const isOurs = (eventId: string | null | undefined) => !!eventId && eventId.includes(`EV-PT-${STAMP}-`);

/** The scheduled events, created in global setup so their real clocks run while the other specs do. */
export const SCHED = {
  main: id("SCH"), // gap 2, window 8 (room for a third reminder, so the two-reminder cap is tested)
  short: id("SHORT"), // gap 1, window 2: reminder 2 would land on the close, so it is not sent
  vipcap: id("VIPCAP"), // gap 2, window 4, capacity 2: a non-VIP replies first, then three VIP couples
  mail: id("MAIL"), // gap 2, window 6, replies by email through Gmail (only when the deployment sends mail)
} as const;

export type Msg = { id: number; event_id: string; guest_id: string | null; direction: "in" | "out"; kind: string; subject: string; body: string; to_addr: string | null; created_at: number; delivery: string; delivery_note: string | null; ext_id: string | null; ext_thread_id: string | null; rfc_id: string | null; reading: { status: string; plus_ones: number | null; source?: string } | null };
export type Alert = { id: number; event_id: string; guest_id: string | null; type: string; title: string; status: string; needs_decision: boolean; created_at: number };
export type EvView = {
  event: { event_id: string; status: string; started_at: number; close_at: number; closed_at: number | null; final_body: string | null; warnings: string[] };
  counts: { invited: number; replied: number; attending: number; waitlisted: number; declined: number; noReply: number };
  seatsUsed: number;
  lines: { guest_id: string; status: string; seats: number }[];
  guests: { guest_id: string; status: string; reminders_sent: number; answered: string; plus_ones: number }[];
  isFinal: boolean;
};
export type State = { now: number; events: EvView[]; alerts: Alert[]; messages: Msg[]; uploads: { id: number; event_id: string | null; ok: boolean; filename: string }[]; scheduler: { lastAt: number; source: string } | null };

export async function getState(request: APIRequestContext): Promise<State> {
  const r = await request.get("/api/state");
  expect(r.ok(), `GET /api/state ${r.status()}`).toBe(true);
  return (await r.json()) as State;
}
export const eventOf = (s: State, eventId: string) => s.events.find((e) => e.event.event_id === eventId);
export const msgsOf = (s: State, eventId: string, guestId?: string | null) =>
  s.messages.filter((m) => m.event_id === eventId && (guestId === undefined || m.guest_id === guestId));
export const kindsOf = (s: State, eventId: string, guestId: string) => msgsOf(s, eventId, guestId).map((m) => m.kind);

// ---------------------------------------------------------------------------------------------
// Addresses. Every guest and host address in a test sheet is a real mailbox the suite can read:
// plus-addresses of the Gmail account the deployment sends from (TEST_INBOX, found by global
// setup), e.g. <account>+ev-pt-x-ui-g1@gmail.com. The app sends wherever the sheet says, so in
// live mode these land in that inbox, and a guest's reply can come From that exact address.
// Without Gmail access the suite falls back to example.com, which is only safe when the
// deployment does not deliver to real addresses (stored or redirect mode).
const inbox = () => process.env.TEST_INBOX ?? "";
const plus = (tag: string) => {
  const [local, domain] = inbox().split("@");
  return `${local}+${tag.toLowerCase()}@${domain}`;
};
export const guestAddress = (eventId: string, g: string | number) => {
  const n = typeof g === "number" ? g : Number(g.slice(1));
  return inbox() ? plus(`${eventId}-g${n}`) : `g${n}.${eventId.toLowerCase()}@example.com`;
};
export const hostAddress = (eventId: string) => (inbox() ? plus(`${eventId}-host`) : "host@basilbrass.example");

const NAMES = ["Aarav Mehta", "Bhavna Shah", "Charu Nair", "Dev Kapoor", "Esha Joshi", "Farhan Qureshi", "Gauri Patil", "Harsh Vora", "Ishita Rao", "Jay Deshmukh", "Kavya Menon", "Lakshya Bose", "Meera Iyer", "Neil Dsouza", "Ojas Kulkarni", "Pooja Sinha"];

/** An event workbook in memory: guests G001.. with the given VIP positions (1-based), sheet addresses as above. */
export async function eventFile(o: { id: string; name: string; capacity: number; guests: number; vips?: number[]; gap?: number; window?: number }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet("Guests");
  g.addRow(["guest_id", "name", "email", "vip"]);
  for (let i = 1; i <= o.guests; i++) {
    const nm = NAMES[(i - 1) % NAMES.length] + (i > NAMES.length ? ` ${i}` : "");
    g.addRow([`G${String(i).padStart(3, "0")}`, nm, guestAddress(o.id, i), o.vips?.includes(i) ? "Yes" : "No"]);
  }
  const e = wb.addWorksheet("Event");
  e.addRow(["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"]);
  e.addRow([o.id, o.name, o.capacity, hostAddress(o.id), o.gap ?? 5, o.window ?? 30]);
  return { name: `${o.id}.xlsx`, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
}

/** Upload a stamped event through the API; fails the test if the file is rejected. */
export async function upload(request: APIRequestContext, o: Parameters<typeof eventFile>[0]) {
  const res = await request.post("/api/upload", { multipart: { file: await eventFile(o) } });
  const j = await res.json();
  expect(j.ok, `${o.id}: ${JSON.stringify(j.errors)}`).toBe(true);
  return j as { ok: true; warnings: string[] };
}

/** Reply as a guest through the API (the same route the Mail reply box posts to). */
export async function reply(request: APIRequestContext, eventId: string, guestId: string, text: string) {
  const res = await request.post("/api/reply", { data: { eventId, guestId, text }, timeout: 60_000 });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as { reading?: { status: string; plus_ones: number | null; source?: string } };
}

/**
 * Reply and require the reading the scenario depends on. A misread in setup would otherwise show up
 * minutes later as a wrong headcount line with no explanation, so it fails here, by name.
 */
export async function replyAs(request: APIRequestContext, eventId: string, guestId: string, text: string, want: { status: string[]; plus?: number }) {
  const r = (await reply(request, eventId, guestId, text)).reading;
  const ok = !!r && want.status.includes(r.status) && (want.plus === undefined || (r.plus_ones ?? 0) === want.plus);
  if (!ok) throw new Error(`Setup: ${eventId} ${guestId} "${text}" was read as ${JSON.stringify(r)}; the scenario needs ${JSON.stringify(want)}`);
}

/** Delete stamped events (EV-PT-...) left by an earlier run that was killed before its teardown. */
export async function sweepStale(request: APIRequestContext, olderThanMs = 3 * 60 * 60_000) {
  const s = await getState(request);
  const now = s.now;
  const stale = s.events.filter((e) => e.event.event_id.startsWith("EV-PT-") && !isOurs(e.event.event_id) && now - e.event.started_at > olderThanMs);
  for (const e of stale) await request.delete(`/api/events/${encodeURIComponent(e.event.event_id)}`);
  return stale.map((e) => e.event.event_id);
}

/** Delete every event and upload row this run created, then prove none is left. */
export async function cleanup(baseURL: string) {
  const ctx = await pwRequest.newContext({ baseURL });
  try {
    for (let pass = 0; pass < 2; pass++) {
      const s = await getState(ctx);
      const ids = new Set<string>();
      for (const e of s.events) if (isOurs(e.event.event_id)) ids.add(e.event.event_id);
      for (const u of s.uploads) if (isOurs(u.event_id)) ids.add(u.event_id!);
      for (const m of s.messages) if (isOurs(m.event_id)) ids.add(m.event_id);
      for (const a of s.alerts) if (isOurs(a.event_id)) ids.add(a.event_id);
      for (const i of ids) await ctx.delete(`/api/events/${encodeURIComponent(i)}`);
    }
    const s = await getState(ctx);
    const left = [
      ...s.events.map((e) => e.event.event_id),
      ...s.uploads.map((u) => u.event_id),
      ...s.messages.map((m) => m.event_id),
      ...s.alerts.map((a) => a.event_id),
    ].filter(isOurs);
    if (left.length) throw new Error(`cleanup left rows behind: ${[...new Set(left)].join(", ")}`);
  } finally {
    await ctx.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// Email mode. Global setup sends one probe invitation and sets:
//   MAIL_MODE = "stored"     the deployment has no mail driver: every message is "not delivered"
//   MAIL_MODE = "gmail-mock" Gmail sends everything to one redirect inbox (MAIL_TO), with the
//                            intended recipient in a header at the top of the body
// Anything else (mail to real guest addresses) stops the run before more mail is created.
//   MAIL_MODE = "gmail-live" Gmail sends to the addresses in the sheet (MAIL_LIVE=1)
export const mailMode = () => (process.env.MAIL_MODE ?? "stored") as "stored" | "gmail-mock" | "gmail-live";
export const sendsMail = () => mailMode() !== "stored";
export const mailTo = () => process.env.MAIL_TO ?? "";
export const MOCK_NOTE = /^delivered to (\S+) \(mock\) via Gmail$/;
export const LIVE_NOTE = /^delivered to (\S+) via Gmail$/;
/**
 * The address a delivery note says the mail went to, whatever the build's wording
 * ("delivered to X via Gmail", "sent from Gmail to X", ...). Null when the note names none.
 */
export const noteAddress = (note: string | null | undefined) => (note ?? "").match(/[^\s<>()"',;:]+@[^\s<>()"',;:]+\.[a-z]{2,}/i)?.[0]?.toLowerCase() ?? null;
export const noteIsMock = (note: string | null | undefined) => /\bmock\b/i.test(note ?? "");

// Gmail access for the tests: read sent mail, and post guest replies into the app's inbox.
// Uses the same Google account the deployment sends from. Credentials come from the environment
// or from .env.local (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GMAIL_REFRESH_TOKEN).
type GmailMsg = { id: string; threadId: string; labelIds: string[]; headers: Record<string, string>; body: string };
let gtoken: { v: string; until: number } | null = null;

function gcreds(): Record<string, string> | null {
  const keys = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"];
  const out: Record<string, string> = {};
  for (const k of keys) if (process.env[k]) out[k] = process.env[k]!;
  if (Object.keys(out).length < 3 && fs.existsSync(".env.local")) {
    for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m && keys.includes(m[1]) && !out[m[1]]) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return Object.keys(out).length === 3 ? out : null;
}
export const gmailAvailable = () => !!gcreds();

async function gapi<T>(p: string, init: RequestInit = {}): Promise<T> {
  if (!gtoken || Date.now() > gtoken.until) {
    const c = gcreds();
    if (!c) throw new Error("no Gmail credentials for the tests (env or .env.local)");
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ client_id: c.GOOGLE_CLIENT_ID, client_secret: c.GOOGLE_CLIENT_SECRET, refresh_token: c.GMAIL_REFRESH_TOKEN, grant_type: "refresh_token" }) });
    const j = (await r.json()) as { access_token?: string; error?: string };
    if (!j.access_token) throw new Error(`Google sign-in failed: ${j.error}`);
    gtoken = { v: j.access_token, until: Date.now() + 40 * 60_000 };
  }
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me" + p, { ...init, headers: { authorization: `Bearer ${gtoken.v}`, "content-type": "application/json" } });
  const j = await r.json();
  if (!r.ok) throw new Error(`Gmail ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j as T;
}

const unb64 = (s = "") => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: { name: string; value: string }[] };
const textOf = (p: Part): string => (p.mimeType?.startsWith("text/plain") && p.body?.data ? unb64(p.body.data) : (p.parts ?? []).map(textOf).find(Boolean) ?? (p.body?.data ? unb64(p.body.data) : ""));

export async function gmailMessage(id: string): Promise<GmailMsg> {
  const j = await gapi<{ id: string; threadId: string; labelIds?: string[]; payload: Part }>(`/messages/${id}?format=full`);
  const headers: Record<string, string> = {};
  for (const h of j.payload.headers ?? []) headers[h.name.toLowerCase()] = h.value;
  return { id: j.id, threadId: j.threadId, labelIds: j.labelIds ?? [], headers, body: textOf(j.payload) };
}

export async function gmailAccount(): Promise<string> {
  return (await gapi<{ emailAddress: string }>("/profile")).emailAddress;
}

/** Ids of every Gmail message whose subject carries this event id (sent or received). */
export async function gmailSearch(eventId: string): Promise<string[]> {
  const out: string[] = [];
  let page = "";
  do {
    const qs = new URLSearchParams({ q: `subject:"[${eventId}]" newer_than:1d`, maxResults: "100", ...(page ? { pageToken: page } : {}) });
    const j = await gapi<{ messages?: { id: string }[]; nextPageToken?: string }>(`/messages?${qs}`);
    out.push(...(j.messages ?? []).map((m) => m.id));
    page = j.nextPageToken ?? "";
  } while (page);
  return out;
}

/**
 * The copy of an app email that arrived in the recipient's inbox (the sheet address is a
 * plus-address of the test inbox). Works whichever Gmail account the deployment sends from.
 */
export async function receivedCopy(m: Msg): Promise<GmailMsg | null> {
  if (m.ext_id) {
    const own = await gmailMessage(m.ext_id).catch(() => null); // same account: one message, SENT + INBOX
    if (own && own.headers.subject === m.subject) return own;
  }
  if (!m.to_addr) return null;
  const qs = new URLSearchParams({ q: `to:${m.to_addr} subject:"${m.subject.replace(/"/g, "")}" newer_than:1d`, maxResults: "5" });
  const j = await gapi<{ messages?: { id: string }[] }>(`/messages?${qs}`);
  for (const x of j.messages ?? []) {
    const g = await gmailMessage(x.id);
    if (g.headers.subject === m.subject && (g.headers.to ?? "").toLowerCase().includes(m.to_addr.toLowerCase())) return g;
  }
  return null;
}

/**
 * A guest's reply by email, as their mail client would send it: From the guest's sheet address,
 * "Re: <subject>", threaded with In-Reply-To onto the app's email, quoted history below. It lands
 * in the app's inbox, which the app polls about once a minute.
 */
export async function emailReply(to: Msg, text: string, o: { auto?: boolean } = {}) {
  const me = await gmailAccount();
  // Reply as the guest's mail client would: to whoever sent the email that arrived, threaded on the
  // Message-ID that arrived, From the guest's own sheet address (a plus-address of this inbox).
  const got = await receivedCopy(to);
  const sender = (got?.headers.from.match(/<([^>]+)>/)?.[1] ?? got?.headers.from ?? me).trim();
  const msgId = got?.headers["message-id"] ?? to.rfc_id ?? null;
  const ours = to.to_addr && to.to_addr.split("+")[0] === me.split("@")[0] && to.to_addr.endsWith("@" + me.split("@")[1]);
  const from = ours ? to.to_addr! : me;
  const lines = [
    `From: ${from}`,
    `To: ${sender}`,
    `Subject: Re: ${to.subject}`,
    ...(msgId ? [`In-Reply-To: ${msgId}`, `References: ${msgId}`] : []),
    ...(o.auto ? ["Auto-Submitted: auto-replied", "X-Autoreply: yes"] : []),
    "Content-Type: text/plain; charset=UTF-8",
    "",
    text,
    "",
    `On ${new Date().toUTCString()}, Basil & Brass <${sender}> wrote:`,
    ...to.body.split("\n").slice(0, 6).map((l) => "> " + l),
  ];
  const raw = Buffer.from(lines.join("\r\n")).toString("base64url");
  const threadId = got?.threadId ?? to.ext_thread_id;
  return gapi<{ id: string; threadId: string }>("/messages/send", { method: "POST", body: JSON.stringify(threadId ? { raw, threadId } : { raw }) });
}

/** Wait until every outbound message of an event has left the outbox. */
export async function outboxDrained(request: APIRequestContext, eventId: string, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const pending = msgsOf(await getState(request), eventId).filter((m) => m.direction === "out" && (m.delivery === "queued" || m.delivery === "sending"));
    if (!pending.length) return;
    if (Date.now() > until) throw new Error(`${eventId}: ${pending.length} message(s) still in the outbox`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export const outOf = (s: State, eventId: string, g: string | null, kind: string) => msgsOf(s, eventId, g).filter((m) => m.direction === "out" && m.kind === kind);

/** Everything that must be true of one email the app sent, checked in Gmail itself. */
export async function expectSentViaGmail(m: Msg, eventId: string) {
  expect(m.delivery, `${m.kind} ${m.guest_id ?? "host"}: ${m.delivery_note}`).toBe("sent");
  if (mailMode() === "gmail-live") {
    // Sent to exactly the address in the sheet, and it arrived in that address's inbox.
    expect(noteAddress(m.delivery_note), `delivery note: ${m.delivery_note}`).toBe(m.to_addr?.toLowerCase());
    const g = await receivedCopy(m);
    expect(g, `${m.kind} ${m.guest_id ?? "host"}: arrived at ${m.to_addr}`).not.toBeNull();
    expect(g!.labelIds, "arrived in the recipient's inbox").toContain("INBOX");
    // R11: exactly the sheet's address and nobody else: no other To, no Cc, no Bcc.
    const toAddrs = (g!.headers.to ?? "").split(",").map((x) => (x.match(/<([^>]+)>/)?.[1] ?? x).trim().toLowerCase()).filter(Boolean);
    expect(toAddrs, "addressed exactly as in the sheet").toEqual([m.to_addr!.toLowerCase()]);
    expect(g!.headers.cc, "no Cc").toBeUndefined();
    expect(g!.headers.bcc, "no Bcc").toBeUndefined();
    expect(g!.headers.subject).toBe(m.subject);
    expect(g!.headers.subject.startsWith(`[${eventId}]`)).toBe(true);
    expect(g!.body).not.toContain("[MOCK MODE]");
    expect(g!.body.replace(/\r\n/g, "\n")).toContain(m.body.split("\n")[0]);
    return g!;
  }
  expect(m.ext_id, "Gmail message id").toBeTruthy();
  const g = await gmailMessage(m.ext_id!);
  expect(g.labelIds).toContain("SENT");
  expect(g.headers.from).toContain(await gmailAccount());
  expect(g.headers.from).toContain("Basil & Brass");
  expect(g.headers.subject).toBe(m.subject);
  expect(g.headers.subject.startsWith(`[${eventId}]`)).toBe(true);
  expect(noteIsMock(m.delivery_note), `delivery note: ${m.delivery_note}`).toBe(true);
  expect(g.headers.to, "goes only to the redirect inbox").toBe(mailTo());
  expect(g.headers.cc, "no Cc").toBeUndefined();
  expect(g.headers.bcc, "no Bcc").toBeUndefined();
  expect(g.body).toContain(`[MOCK MODE] Intended recipient: ${m.to_addr}`);
  expect(g.body).toContain(`[Event ${eventId} | ${m.guest_id ? `guest ${m.guest_id}` : "host"} | ${m.kind}]`);
  expect(g.body.replace(/\r\n/g, "\n")).toContain(m.body.split("\n")[0]);
  return g;
}

/** The Message-ID of an app email as it arrived: what a guest's reply threads onto. */
export async function arrivedMessageId(m: Msg): Promise<string | null> {
  return (await receivedCopy(m))?.headers["message-id"] ?? null;
}
