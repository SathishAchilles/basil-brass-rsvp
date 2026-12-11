import { Resend } from "resend";
import { q, type MessageRow } from "./db";
import { gmailAccount, gmailConfigured, gmailSend, storedMessageId } from "./gmail";

export interface OutMail {
  event_id: string;
  guest_id: string | null; // null = host
  kind: string;
  to: string; // intended recipient
  subject: string;
  body: string;
}

/** Store an email in the thread and queue it for delivery. */
export async function enqueue(m: OutMail): Promise<number> {
  const rows = await q<{ id: number }>(
    `INSERT INTO messages (event_id, guest_id, direction, kind, to_addr, subject, body, created_at, delivery)
     VALUES ($1,$2,'out',$3,$4,$5,$6,$7,'queued') RETURNING id`,
    [m.event_id, m.guest_id, m.kind, m.to, m.subject, m.body, Date.now()],
  );
  return rows[0].id;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let resend: Resend | null = null;

export function mockRecipient(): string | null {
  return process.env.MOCK_RECIPIENT || null;
}

/**
 * Which service delivers mail. MAIL_DRIVER=gmail must be set explicitly: having Google
 * credentials in .env.local is not enough, so a dev or test server never sends by accident.
 * Without MAIL_DRIVER, Resend is used when RESEND_API_KEY is set (the original setup).
 */
export function mailDriver(): "gmail" | "resend" | "none" {
  const d = (process.env.MAIL_DRIVER || "").toLowerCase();
  if (d === "gmail") return gmailConfigured() ? "gmail" : "none";
  if (d === "resend" || (!d && process.env.RESEND_API_KEY)) return process.env.RESEND_API_KEY ? "resend" : "none";
  return "none";
}

/** MAIL_LIVE=1 sends to the real guest and host addresses; otherwise everything is redirected. */
export const mailLive = () => process.env.MAIL_LIVE === "1";

function mockHeader(m: MessageRow) {
  return `[MOCK MODE] Intended recipient: ${m.to_addr}\n[Event ${m.event_id}${m.guest_id ? " | guest " + m.guest_id : " | host"} | ${m.kind}]\n------------------------------\n\n`;
}

/** Where this message actually goes, or why it is not sent. */
async function recipientFor(m: MessageRow, driver: "gmail" | "resend"): Promise<{ to: string; mock: boolean } | { skip: string }> {
  if (mailLive()) return m.to_addr ? { to: m.to_addr, mock: false } : { skip: "no recipient address" };
  const mock = mockRecipient() ?? (driver === "gmail" ? await gmailAccount() : null);
  return mock ? { to: mock, mock: true } : { skip: "MOCK_RECIPIENT not set; stored in thread only" };
}

async function sendViaGmail(m: MessageRow, to: string, mock: boolean): Promise<string> {
  // Thread follow-ups (reminders, clarifications) onto the earlier mail to the same guest.
  const prev = m.guest_id
    ? (
        await q<MessageRow>(
          `SELECT * FROM messages WHERE event_id=$1 AND guest_id=$2 AND direction='out' AND ext_thread_id IS NOT NULL AND id < $3 ORDER BY id DESC LIMIT 1`,
          [m.event_id, m.guest_id, m.id],
        )
      )[0]
    : undefined;
  const rfcId = `<bb-${m.event_id}-${m.id}-${Date.now().toString(36)}@basil-brass.rsvp>`;
  const sent = await gmailSend({
    to,
    subject: m.subject,
    text: (mock ? mockHeader(m) : "") + m.body,
    fromName: "Basil & Brass",
    messageId: rfcId,
    inReplyTo: prev?.rfc_id ?? null,
    // Gmail only files a message into a thread when the subject matches.
    threadId: prev && prev.subject === m.subject ? prev.ext_thread_id : null,
  });
  const stored = await storedMessageId(sent.id).catch(() => null);
  await q(`UPDATE messages SET ext_id=$2, ext_thread_id=$3, rfc_id=$4 WHERE id=$1`, [m.id, sent.id, sent.threadId, stored ?? rfcId]);
  return `delivered to ${to}${mock ? " (mock)" : ""} via Gmail`;
}

async function sendViaResend(m: MessageRow, to: string, mock: boolean): Promise<string> {
  resend ??= new Resend(process.env.RESEND_API_KEY!);
  const { error } = await resend.emails.send({
    from: process.env.RESEND_FROM || "Basil & Brass <onboarding@resend.dev>",
    to: [to],
    subject: m.subject,
    text: (mock ? mockHeader(m) : "") + m.body,
  });
  if (error) throw new Error(error.message);
  return `delivered to ${to}${mock ? " (mock)" : ""}`;
}

/** A provider error that clears by itself: rate limits, per-minute and daily quotas. */
export function isTemporaryLimit(note: string): boolean {
  return /\b429\b|rate.?limit|too many|quota|sending limit|try again later|backend error|\b50[234]\b/i.test(note);
}

/**
 * Deliver queued mail through the configured driver (see mailDriver). Unless MAIL_LIVE=1,
 * every email goes to MOCK_RECIPIENT (Gmail: the signed-in account) with the intended
 * recipient in a body header. Throttled to stay under the providers' per-second limits.
 */
export async function flushOutbox(budgetMs = 45_000): Promise<{ sent: number; failed: number; left: number }> {
  const deadline = Date.now() + budgetMs;
  let sent = 0;
  let failed = 0;

  // Recover rows stuck in "sending" (e.g. a function was killed mid-send).
  await q(`UPDATE messages SET delivery='queued' WHERE delivery='sending' AND created_at < $1`, [Date.now() - 5 * 60_000]);

  while (Date.now() < deadline) {
    // Host mail first, then oldest first. Several flushes can run at once (every tick, and after
    // each reply, upload and decision), so a guest's email is never claimed while an earlier email
    // to that guest is still queued or sending: it must thread onto that one, which needs its Gmail ids.
    const rows = await q<MessageRow>(
      `UPDATE messages SET delivery='sending'
       WHERE id = (SELECT m.id FROM messages m
                    WHERE m.direction='out' AND m.delivery='queued'
                      AND NOT EXISTS (SELECT 1 FROM messages p
                                       WHERE p.event_id=m.event_id AND p.guest_id=m.guest_id
                                         AND p.direction='out' AND p.id < m.id
                                         AND p.delivery IN ('queued','sending'))
                    ORDER BY (m.guest_id IS NULL) DESC, m.id ASC LIMIT 1)
         AND delivery='queued'
       RETURNING *`,
    );
    if (rows.length === 0) break;
    const m = rows[0];
    const driver = mailDriver();
    if (driver === "none") {
      await q(`UPDATE messages SET delivery='not_delivered', delivery_note=$2 WHERE id=$1`, [m.id, "no mail service configured; stored in thread only"]);
      continue;
    }
    try {
      const r = await recipientFor(m, driver);
      if ("skip" in r) {
        await q(`UPDATE messages SET delivery='not_delivered', delivery_note=$2 WHERE id=$1`, [m.id, r.skip]);
        continue;
      }
      const note = driver === "gmail" ? await sendViaGmail(m, r.to, r.mock) : await sendViaResend(m, r.to, r.mock);
      await q(`UPDATE messages SET delivery='sent', delivery_note=$2 WHERE id=$1`, [m.id, note]);
      sent++;
    } catch (e) {
      const note = e instanceof Error ? e.message : String(e);
      // Rate limits and quotas (Gmail answers 429, or 403 "Quota exceeded" / "User-rate limit
      // exceeded" / daily sending limit) are temporary: the email goes back in the queue and this
      // round stops, so the provider is not hammered; the next tick (30 s) tries again. Anything
      // else is recorded as failed.
      const retry = isTemporaryLimit(note);
      await q(`UPDATE messages SET delivery=$2, delivery_note=$3 WHERE id=$1`, [
        m.id,
        retry ? "queued" : "failed",
        (retry ? "waiting to retry: " : "") + note.slice(0, 280),
      ]);
      if (retry) break;
      failed++;
    }
    await sleep(600);
  }
  const left = await q<{ n: number }>(`SELECT count(*)::int AS n FROM messages WHERE direction='out' AND delivery='queued'`);
  return { sent, failed, left: left[0]?.n ?? 0 };
}
