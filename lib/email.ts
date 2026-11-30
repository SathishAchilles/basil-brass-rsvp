import { Resend } from "resend";
import { q, type MessageRow } from "./db";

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
 * Deliver queued mail via Resend. In mock mode every email goes to
 * MOCK_RECIPIENT with the intended recipient in a body header.
 * Throttled to stay under Resend's 2 requests/second limit.
 */
export async function flushOutbox(budgetMs = 45_000): Promise<{ sent: number; failed: number; left: number }> {
  const deadline = Date.now() + budgetMs;
  let sent = 0;
  let failed = 0;

  // Recover rows stuck in "sending" (e.g. a function was killed mid-send).
  await q(`UPDATE messages SET delivery='queued' WHERE delivery='sending' AND created_at < $1`, [Date.now() - 5 * 60_000]);

  while (Date.now() < deadline) {
    // Host mail first, then oldest first.
    const rows = await q<MessageRow>(
      `UPDATE messages SET delivery='sending'
       WHERE id = (SELECT id FROM messages WHERE direction='out' AND delivery='queued'
                   ORDER BY (guest_id IS NULL) DESC, id ASC LIMIT 1)
         AND delivery='queued'
       RETURNING *`,
    );
    if (rows.length === 0) break;
    const m = rows[0];
    const key = process.env.RESEND_API_KEY;
    const mock = mockRecipient();
    if (!key || !mock) {
      await q(`UPDATE messages SET delivery='not_delivered', delivery_note=$2 WHERE id=$1`, [
        m.id,
        !key ? "RESEND_API_KEY not set; stored in thread only" : "MOCK_RECIPIENT not set; stored in thread only",
      ]);
      continue;
    }
    try {
      resend ??= new Resend(key);
      const header = `[MOCK MODE] Intended recipient: ${m.to_addr}\n[Event ${m.event_id}${m.guest_id ? " | guest " + m.guest_id : " | host"} | ${m.kind}]\n------------------------------\n\n`;
      const { error } = await resend.emails.send({
        from: process.env.RESEND_FROM || "Basil & Brass <onboarding@resend.dev>",
        to: [mock],
        subject: m.subject,
        text: header + m.body,
      });
      if (error) throw new Error(error.message);
      await q(`UPDATE messages SET delivery='sent', delivery_note=$2 WHERE id=$1`, [m.id, `delivered to ${mock} (mock)`]);
      sent++;
    } catch (e) {
      failed++;
      const note = e instanceof Error ? e.message : String(e);
      // Rate limits are retried; anything else is recorded as failed.
      const retry = /rate|429|too many/i.test(note);
      await q(`UPDATE messages SET delivery=$2, delivery_note=$3 WHERE id=$1`, [
        m.id,
        retry ? "queued" : "failed",
        note.slice(0, 300),
      ]);
      if (retry) await sleep(1500);
    }
    await sleep(600);
  }
  const left = await q<{ n: number }>(`SELECT count(*)::int AS n FROM messages WHERE direction='out' AND delivery='queued'`);
  return { sent, failed, left: left[0]?.n ?? 0 };
}
