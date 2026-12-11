import { q, type AlertRow, type EventRow, type GuestDb, type MessageRow } from "./db";
import { enqueue, flushOutbox, mailDriver, mailLive } from "./email";
import { getInboxMessage, listRecentInbox } from "./gmail";
import { readReply, groupDietary, draftClarification } from "./ai";
import { parseAndValidate } from "./core/readWorkbook";
import { computeSeating, vipSeatDemand } from "./core/seating";
import { countDietary, type DietaryPerson } from "./core/dietary";
import { finalHeadcountSubject, formatFinalHeadcountBody } from "./core/headcount";
import { reminderDue, vipSilenceAlertDue } from "./core/schedule";
import type { ReplyReading, SeatingGuest } from "./core/types";
import * as T from "./templates";

// ---------------------------------------------------------------------------
// small data helpers
// ---------------------------------------------------------------------------

export async function getEvent(id: string): Promise<EventRow | null> {
  return (await q<EventRow>(`SELECT * FROM events WHERE event_id=$1`, [id]))[0] ?? null;
}
export async function getGuests(id: string): Promise<GuestDb[]> {
  return q<GuestDb>(`SELECT * FROM guests WHERE event_id=$1 ORDER BY ord`, [id]);
}
async function getGuest(eventId: string, guestId: string): Promise<GuestDb | null> {
  return (await q<GuestDb>(`SELECT * FROM guests WHERE event_id=$1 AND guest_id=$2`, [eventId, guestId]))[0] ?? null;
}

const GUEST_COLS = new Set([
  "answer", "stopped", "replied", "plus_ones", "plus_basis", "dietary_own", "dietary_pp", "needs_host",
  "host_declined", "clear_at", "last_reply_at", "reminders_sent", "reminder1_at", "last_chase_at",
  "clarification_sent", "vip_silence_alerted", "vip_noreply_escalated", "vip_unclear_escalated",
  "final_status", "final_seats",
]);
async function updateGuest(eventId: string, guestId: string, patch: Partial<GuestDb>) {
  const keys = Object.keys(patch).filter((k) => GUEST_COLS.has(k));
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${k}=$${i + 3}`).join(", ");
  await q(`UPDATE guests SET ${sets} WHERE event_id=$1 AND guest_id=$2`, [
    eventId,
    guestId,
    ...keys.map((k) => (patch as Record<string, unknown>)[k] ?? null),
  ]);
}

export function toSeatingGuests(guests: GuestDb[]): SeatingGuest[] {
  return guests.map((g) => ({
    guest_id: g.guest_id,
    name: g.name,
    vip: g.vip,
    answer: g.answer,
    stopped: g.stopped,
    plus_ones: g.plus_ones,
    needs_host_decision: g.needs_host,
    host_declined: g.host_declined,
    clear_at: g.clear_at ?? 0,
  }));
}

const evT = (ev: EventRow) => ({ event_id: ev.event_id, event_name: ev.event_name });
const guT = (g: GuestDb) => ({ guest_id: g.guest_id, name: g.name, vip: g.vip });

async function raiseAlert(a: {
  ev: EventRow;
  guest_id: string | null;
  type: string;
  title: string;
  detail: string;
  needs_decision: boolean;
  payload?: Record<string, unknown>;
  mail: { subject: string; body: string };
}) {
  // One open decision per guest and type: a guest who repeats themselves updates the decision the
  // host already has (latest reading wins) instead of stacking a second one. The host is emailed
  // again only when the request itself changed (e.g. a party of 7 became 9).
  if (a.needs_decision && a.guest_id) {
    const open = (
      await q<AlertRow>(
        `SELECT * FROM alerts WHERE event_id=$1 AND guest_id=$2 AND type=$3 AND needs_decision AND status IN ('pending','held') ORDER BY id DESC LIMIT 1`,
        [a.ev.event_id, a.guest_id, a.type],
      )
    )[0];
    if (open) {
      await q(`UPDATE alerts SET title=$2, detail=$3, payload=$4 WHERE id=$1`, [open.id, a.title, a.detail, a.payload ? JSON.stringify(a.payload) : null]);
      if (open.title !== a.title) {
        await enqueue({ event_id: a.ev.event_id, guest_id: null, kind: "host_decision", to: a.ev.host_email, ...a.mail });
      }
      return;
    }
  }
  await q(
    `INSERT INTO alerts (event_id, guest_id, type, title, detail, status, created_at, needs_decision, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [a.ev.event_id, a.guest_id, a.type, a.title, a.detail, a.needs_decision ? "pending" : "info", Date.now(), a.needs_decision, a.payload ? JSON.stringify(a.payload) : null],
  );
  await enqueue({ event_id: a.ev.event_id, guest_id: null, kind: a.type === "escalation" ? "vip_escalation" : "host_decision", to: a.ev.host_email, ...a.mail });
}

// ---------------------------------------------------------------------------
// upload
// ---------------------------------------------------------------------------

export interface UploadOutcome {
  ok: boolean;
  event_id?: string;
  errors: string[];
  warnings: string[];
  hostNotified: boolean;
  guestCount?: number;
}

export async function handleUpload(buf: Buffer, filename: string): Promise<UploadOutcome> {
  let result;
  try {
    const existing = new Set((await q<{ event_id: string }>(`SELECT event_id FROM events`)).map((r) => r.event_id));
    result = await parseAndValidate(buf, { existingEventIds: existing });
  } catch (e) {
    result = { ok: false, errors: ["Invalid file: unexpected problem reading the file (" + (e instanceof Error ? e.message : "unknown") + ")"], warnings: [] } as Awaited<ReturnType<typeof parseAndValidate>>;
  }

  if (!result.ok || !result.event || !result.guests) {
    let hostNotified = false;
    if (result.hostEmail) {
      const m = T.fileRejected(result.eventIdGuess || "EV-UNKNOWN", result.errors, result.warnings);
      await enqueue({
        event_id: result.eventIdGuess || "EV-UNKNOWN",
        guest_id: null,
        kind: "file_rejected",
        to: result.hostEmail,
        ...m,
      });
      hostNotified = true;
    }
    await q(`INSERT INTO upload_log (created_at, filename, event_id, ok, errors, warnings, host_notified) VALUES ($1,$2,$3,false,$4,$5,$6)`, [
      Date.now(), filename, result.eventIdGuess ?? null, JSON.stringify(result.errors), JSON.stringify(result.warnings), hostNotified,
    ]);
    return { ok: false, errors: result.errors, warnings: result.warnings, hostNotified, event_id: result.eventIdGuess };
  }

  const e = result.event;
  const now = Date.now();
  const closeMs = now + e.rsvp_window_minutes * 60_000;
  // Claim the event id atomically (protects against a double upload race).
  const claimed = await q(
    `INSERT INTO events (event_id,event_name,capacity,host_email,gap_min,window_min,status,started_at,close_at,warnings)
     VALUES ($1,$2,$3,$4,$5,$6,'running',$7,$8,$9) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
    [e.event_id, e.event_name, e.venue_capacity, e.host_email, e.reminder_gap_minutes, e.rsvp_window_minutes, now, closeMs, JSON.stringify(result.warnings)],
  );
  if (claimed.length === 0) {
    const errors = [`Invalid field found: event_id (Event, row 2): got "${e.event_id}", expected an event id that is not already in use (delete the existing event first to re-run it)`];
    await q(`INSERT INTO upload_log (created_at, filename, event_id, ok, errors, warnings, host_notified) VALUES ($1,$2,$3,false,$4,$5,false)`, [
      now, filename, e.event_id, JSON.stringify(errors), JSON.stringify(result.warnings),
    ]);
    return { ok: false, errors, warnings: result.warnings, hostNotified: false, event_id: e.event_id };
  }

  let ord = 0;
  for (const g of result.guests) {
    await q(
      `INSERT INTO guests (event_id,guest_id,ord,name,email,vip,last_chase_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [e.event_id, g.guest_id, ord++, g.name, g.email, g.vip, now],
    );
    const m = T.invitation({ event_id: e.event_id, event_name: e.event_name }, g, closeMs);
    await enqueue({ event_id: e.event_id, guest_id: g.guest_id, kind: "invitation", to: g.email, ...m });
  }
  await q(`INSERT INTO upload_log (created_at, filename, event_id, ok, errors, warnings, host_notified) VALUES ($1,$2,$3,true,'[]',$4,false)`, [
    now, filename, e.event_id, JSON.stringify(result.warnings),
  ]);
  return { ok: true, event_id: e.event_id, errors: [], warnings: result.warnings, hostNotified: false, guestCount: result.guests.length };
}

// ---------------------------------------------------------------------------
// replies
// ---------------------------------------------------------------------------

export class ReplyError extends Error {}

/**
 * `receivedAt` is when the reply reached the mailbox (Gmail's internalDate). A reply that arrived
 * before the deadline counts as on time even if the inbox is read after it.
 */
export async function processReply(eventId: string, guestId: string, rawText: string, opts: { receivedAt?: number } = {}) {
  const at = Math.min(Date.now(), opts.receivedAt ?? Date.now());
  const text = rawText.trim();
  if (!text) throw new ReplyError("The reply is empty.");
  let ev = await getEvent(eventId);
  if (!ev) throw new ReplyError(`Event ${eventId} was not found.`);
  const guest = await getGuest(eventId, guestId);
  if (!guest) throw new ReplyError(`Guest ${guestId} was not found in ${eventId}.`);

  if (ev.status === "running" && at >= ev.close_at) {
    await closeEvent(eventId);
    ev = (await getEvent(eventId))!;
  }

  const thread = await q<MessageRow>(`SELECT * FROM messages WHERE event_id=$1 AND guest_id=$2 ORDER BY id`, [eventId, guestId]);
  const lastOut = [...thread].reverse().find((m) => m.direction === "out");
  const now = at;
  const inserted = await q<{ id: number }>(
    `INSERT INTO messages (event_id,guest_id,direction,kind,from_addr,to_addr,subject,body,created_at,delivery)
     VALUES ($1,$2,'in','reply',$3,$4,$5,$6,$7,'received') RETURNING id`,
    [eventId, guestId, guest.email, "Basil & Brass", "Re: " + (lastOut?.subject ?? `[${eventId}] RSVP`), text, now],
  );
  const msgId = inserted[0].id;

  const reading = await readReply({
    guestName: guest.name,
    vip: guest.vip,
    eventName: ev.event_name,
    thread: thread.map((m) => ({ direction: m.direction, subject: m.subject, body: m.body })),
    replyText: text,
  });
  await q(`UPDATE messages SET reading=$2 WHERE id=$1`, [msgId, JSON.stringify(reading)]);
  await updateGuest(eventId, guestId, { replied: true, last_reply_at: now });

  if (ev.status === "closed") {
    await handleLateReply(ev, guest, text, reading);
  } else {
    await handleLiveReply(ev, guest, text, reading, now);
  }
  return { reading, closed: ev.status === "closed" };
}

async function handleLateReply(ev: EventRow, guest: GuestDb, text: string, r: ReplyReading) {
  if (r.status === "stop_contact") await updateGuest(ev.event_id, guest.guest_id, { stopped: true });
  const detail = `${guest.name} (${guest.guest_id}) replied AFTER the RSVP window closed:\n"${text}"\n\nGemini reads this as: ${r.status}${r.status === "yes" ? `, ${r.plus_ones ?? 0} plus-one(s)` : ""}. ${r.reason}${r.needs_host_review ? "\nNote: flagged as unusual." : ""}`;
  await raiseAlert({
    ev, guest_id: guest.guest_id, type: "late_reply", title: `Late reply from ${guest.name} (${guest.guest_id})`,
    detail, needs_decision: true, payload: { reading: r },
    mail: T.hostDecision(evT(ev), `late reply from ${guest.name} (${guest.guest_id})`, detail),
  });
  const declined = guest.stopped || guest.final_status === "DECLINED" || guest.answer === "no";
  if (!declined && r.status !== "stop_contact" && r.status !== "no") {
    await enqueue({ event_id: ev.event_id, guest_id: guest.guest_id, kind: "reply_received", to: guest.email, ...T.replyReceived(evT(ev), guT(guest), { late: true }) });
  }
}

async function handleLiveReply(ev: EventRow, guest: GuestDb, text: string, r: ReplyReading, now: number) {
  const id = { e: ev.event_id, g: guest.guest_id };
  const prev = guest.answer;
  let hostAlert: { type: "over4" | "odd_reply"; detail: string; title: string } | null = null;

  if (r.status === "stop_contact") {
    await updateGuest(id.e, id.g, { answer: "no", stopped: true, plus_ones: 0, needs_host: false, clear_at: prev === "no" ? guest.clear_at : now });
  } else if (r.status === "no") {
    await updateGuest(id.e, id.g, { answer: "no", plus_ones: 0, needs_host: false, clear_at: prev === "no" ? guest.clear_at : now });
  } else if (r.status === "yes") {
    const keepParty = r.plus_one_basis === null && prev === "yes";
    const plus = keepParty ? guest.plus_ones : (r.plus_ones ?? 0);
    const noDiet = r.dietary_own === null && r.dietary_plus_ones === null && prev === "yes";
    await updateGuest(id.e, id.g, {
      answer: "yes",
      plus_ones: plus,
      plus_basis: keepParty ? guest.plus_basis : r.plus_one_basis,
      dietary_own: noDiet ? guest.dietary_own : r.dietary_own,
      dietary_pp: noDiet ? guest.dietary_pp : r.dietary_plus_ones,
      needs_host: r.needs_host_review,
      host_declined: false,
      clear_at: prev === "yes" ? guest.clear_at : now,
    });
    if (r.needs_host_review) {
      const over4 = plus > 4;
      hostAlert = {
        type: over4 ? "over4" : "odd_reply",
        title: over4 ? `Party of ${plus + 1} from ${guest.name} (${guest.guest_id})` : `Unusual reply from ${guest.name} (${guest.guest_id})`,
        detail: `${guest.name} (${guest.guest_id}) replied:\n"${text}"\n\nGemini reads this as: yes, ${plus} plus-one(s). ${r.reason}\nThis party is NOT seated automatically. Accept to seat it as read, Decline, or Hold.`,
      };
    }
  } else if (r.needs_host_review) {
    hostAlert = {
      type: "odd_reply",
      title: `Unusual reply from ${guest.name} (${guest.guest_id})`,
      detail: `${guest.name} (${guest.guest_id}) replied:\n"${text}"\n\nGemini reads this as: ${r.status}. ${r.reason}`,
    };
  }

  if (hostAlert) {
    await raiseAlert({
      ev, guest_id: id.g, type: hostAlert.type, title: hostAlert.title, detail: hostAlert.detail, needs_decision: true,
      payload: { reading: r }, mail: T.hostDecision(evT(ev), hostAlert.title, hostAlert.detail),
    });
  }

  // Guests who declined or asked to be left alone are never emailed again.
  const effective = r.status === "maybe" || r.status === "unclear" ? prev : r.status === "yes" ? "yes" : "no";
  const mailable = !guest.stopped && r.status !== "stop_contact" && effective !== "no";
  if (mailable) {
    await enqueue({
      event_id: id.e, guest_id: id.g, kind: "reply_received", to: guest.email,
      ...T.replyReceived(evT(ev), guT(guest), { hostReview: r.status === "yes" && r.needs_host_review }),
    });
  }

  // No clarification once the deadline has passed (a reply received on time but read after it).
  if ((r.status === "maybe" || r.status === "unclear") && prev === "none" && mailable && Date.now() < ev.close_at) {
    if (!guest.clarification_sent) {
      const claimed = await q(`UPDATE guests SET clarification_sent=true WHERE event_id=$1 AND guest_id=$2 AND NOT clarification_sent RETURNING guest_id`, [id.e, id.g]);
      if (claimed.length) {
        const fb = T.clarificationFallback(evT(ev), guT(guest), ev.close_at);
        const drafted = await draftClarification({ guestName: guest.name, vip: guest.vip, eventName: ev.event_name, replyText: text, deadline: T.fmtTime(ev.close_at) });
        await enqueue({ event_id: id.e, guest_id: id.g, kind: "clarification", to: guest.email, subject: fb.subject, body: drafted || fb.body });
      }
    } else if (guest.vip) {
      await escalateVip(ev, guest, "unclear", `Their latest reply was still unclear: "${text}"`);
    }
  }

  // VIP seat demand beyond capacity: alert the host immediately, once.
  if (r.status === "yes" && guest.vip) await checkVipOverCapacity(ev);
}

async function escalateVip(ev: EventRow, guest: GuestDb, reason: "no_reply" | "unclear", detail: string) {
  const col = reason === "no_reply" ? "vip_noreply_escalated" : "vip_unclear_escalated";
  const claimed = await q(
    `UPDATE guests SET ${col}=true WHERE event_id=$1 AND guest_id=$2 AND NOT vip_noreply_escalated AND NOT vip_unclear_escalated RETURNING guest_id`,
    [ev.event_id, guest.guest_id],
  );
  if (!claimed.length) return;
  const m = T.vipEscalation(evT(ev), guT(guest), reason, detail);
  await raiseAlert({
    ev, guest_id: guest.guest_id, type: "escalation",
    title: `ESCALATION: VIP ${guest.name} (${guest.guest_id}) ${reason === "no_reply" ? "did not reply" : "still unclear"}`,
    detail: m.body, needs_decision: true, mail: m,
  });
}

async function checkVipOverCapacity(ev: EventRow) {
  const guests = await getGuests(ev.event_id);
  const demand = vipSeatDemand(toSeatingGuests(guests));
  if (demand <= ev.capacity) return;
  const claimed = await q(`UPDATE events SET vip_over_alerted=true WHERE event_id=$1 AND NOT vip_over_alerted RETURNING event_id`, [ev.event_id]);
  if (!claimed.length) return;
  const m = T.vipOverCapacity(evT(ev), demand, ev.capacity);
  await raiseAlert({
    ev, guest_id: null, type: "vip_over_capacity", title: `VIPs exceed capacity (${demand} seats wanted, ${ev.capacity} available)`,
    detail: m.body, needs_decision: false, mail: m,
  });
}

// ---------------------------------------------------------------------------
// inbox: guests' email replies (Gmail driver only)
// ---------------------------------------------------------------------------

let lastPoll = 0;
export function resetInboxPollForTests() {
  lastPoll = 0;
}

/**
 * Read new replies from the Gmail inbox and feed them to processReply.
 * Only messages on threads the agent started are opened; the rest of the inbox is never read.
 * Each inbox message is claimed once in inbound_seen, so polling again never double-counts.
 */
/** Even a forced poll waits this long after the previous one. */
const FORCED_POLL_GAP_MS = 10_000;
/** A claim this old belongs to a run that died mid-way; another poll may take it over. */
const CLAIM_STALE_MS = 2 * 60_000;
const MAX_INBOUND_ATTEMPTS = 3;

export async function pollInbox(opts: { force?: boolean } = {}): Promise<{ checked: number; processed: number }> {
  if (mailDriver() !== "gmail") return { checked: 0, processed: 0 };
  const every = opts.force ? Math.min(FORCED_POLL_GAP_MS, Number(process.env.GMAIL_POLL_SECONDS ?? 60) * 1000) : Number(process.env.GMAIL_POLL_SECONDS ?? 60) * 1000;
  if (Date.now() - lastPoll < every) return { checked: 0, processed: 0 };
  lastPoll = Date.now();

  const recent = await listRecentInbox();
  if (!recent.length) return { checked: 0, processed: 0 };
  const ids = recent.map((r) => r.id);
  // Guest threads the agent started. Gmail can group same-subject mail into one thread,
  // so a thread may belong to several guests; In-Reply-To decides in that case.
  const ours = await q<{ ext_thread_id: string; event_id: string; guest_id: string }>(
    `SELECT DISTINCT ext_thread_id, event_id, guest_id FROM messages
      WHERE direction='out' AND guest_id IS NOT NULL AND ext_thread_id = ANY($1::text[])`,
    [[...new Set(recent.map((r) => r.threadId))]],
  );
  if (!ours.length) return { checked: 0, processed: 0 };
  const owners = new Map<string, { event_id: string; guest_id: string }[]>();
  for (const o of ours) owners.set(o.ext_thread_id, [...(owners.get(o.ext_thread_id) ?? []), o]);
  const skip = new Set([
    ...(await q<{ ext_id: string }>(`SELECT ext_id FROM messages WHERE ext_id = ANY($1::text[])`, [ids])).map((r) => r.ext_id), // our own sent mail
    // Done or given up. A reply that failed on a temporary error ("retry") or a claim left by a
    // crashed run (older than CLAIM_STALE_MS) is tried again, up to MAX_INBOUND_ATTEMPTS times.
    ...(
      await q<{ ext_id: string }>(
        `SELECT ext_id FROM inbound_seen WHERE ext_id = ANY($1::text[])
           AND NOT ((outcome = 'retry' OR (outcome = 'claimed' AND seen_at < $2)) AND attempts < $3)`,
        [ids, Date.now() - CLAIM_STALE_MS, MAX_INBOUND_ATTEMPTS],
      )
    ).map((r) => r.ext_id),
  ]);

  let checked = 0;
  let processed = 0;
  // Oldest first, so a guest's later message wins.
  for (const ref of [...recent].reverse()) {
    if (!owners.has(ref.threadId) || skip.has(ref.id)) continue;
    const claimed = await q<{ ext_id: string; attempts: number }>(
      `INSERT INTO inbound_seen (ext_id, seen_at, outcome, attempts) VALUES ($1,$2,'claimed',1)
       ON CONFLICT (ext_id) DO UPDATE SET outcome='claimed', seen_at=$2, attempts=inbound_seen.attempts+1
         WHERE (inbound_seen.outcome = 'retry' OR (inbound_seen.outcome = 'claimed' AND inbound_seen.seen_at < $3))
           AND inbound_seen.attempts < $4
       RETURNING ext_id, attempts`,
      [ref.id, Date.now(), Date.now() - CLAIM_STALE_MS, MAX_INBOUND_ATTEMPTS],
    );
    if (!claimed.length) continue;
    checked++;
    let outcome = "processed";
    let owner: { event_id: string; guest_id: string } | undefined;
    try {
      const msg = await getInboxMessage(ref.id);
      const byHeader = msg.inReplyTo.length
        ? await q<{ event_id: string; guest_id: string }>(
            `SELECT event_id, guest_id FROM messages WHERE direction='out' AND guest_id IS NOT NULL AND rfc_id = ANY($1::text[]) ORDER BY id DESC LIMIT 1`,
            [msg.inReplyTo],
          )
        : [];
      const onThread = owners.get(ref.threadId)!;
      owner = byHeader[0] ?? (onThread.length === 1 ? onThread[0] : undefined);
      const ev = owner ? await getEvent(owner.event_id) : null;
      const guest = owner ? await getGuest(owner.event_id, owner.guest_id) : null;
      if (!owner) outcome = "ignored: thread is shared by several guests and the reply names none";
      else if (!ev || !guest) outcome = "ignored: guest no longer exists";
      else if (msg.internalDate < ev.started_at) outcome = "ignored: older than the event";
      else if (mailLive() && msg.from !== guest.email.toLowerCase()) outcome = `ignored: sent by ${msg.from}, not the guest`;
      else if (msg.auto) outcome = "ignored: automatic reply";
      else if (!msg.text) outcome = "ignored: no new text";
      else {
        await processReply(owner.event_id, owner.guest_id, msg.text, { receivedAt: msg.internalDate });
        processed++;
      }
    } catch (e) {
      // A reply the agent rejects (e.g. the event was deleted) is final. Anything else, such as a
      // Gmail or database error, is retried on a later poll so the guest's answer is not lost.
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      outcome = e instanceof ReplyError || claimed[0].attempts >= MAX_INBOUND_ATTEMPTS ? "error: " + msg : "retry";
      console.error("inbox reply failed", ref.id, e);
    }
    await q(`UPDATE inbound_seen SET outcome=$2, event_id=$3, guest_id=$4 WHERE ext_id=$1`, [ref.id, outcome, owner?.event_id ?? null, owner?.guest_id ?? null]);
  }
  return { checked, processed };
}

// ---------------------------------------------------------------------------
// tick: reminders, VIP heads-up, window close, outbox
// ---------------------------------------------------------------------------

export async function tick(opts: { flush?: boolean; source?: string } = {}) {
  // Replies first, so a reply that arrived before the deadline is counted before the window closes.
  const inbox: { checked: number; processed: number; error?: string } = { checked: 0, processed: 0 };
  const poll = async (force: boolean) => {
    try {
      const r = await pollInbox({ force });
      inbox.checked += r.checked;
      inbox.processed += r.processed;
    } catch (e) {
      console.error("inbox poll failed", e);
      inbox.error = e instanceof Error ? e.message : String(e);
    }
  };
  await poll(false);
  // Before anything irreversible (a reminder, closing the window) read the inbox once more, so a
  // reply that is already in the mailbox is counted first. Once per tick.
  let freshened = false;
  const freshen = async () => {
    if (freshened) return;
    freshened = true;
    await poll(true);
  };
  const now = Date.now();
  const events = await q<EventRow>(`SELECT * FROM events WHERE status='running'`);
  let reminders = 0;
  let closed = 0;
  for (const ev of events) {
    try {
      if (now >= ev.close_at) {
        await freshen();
        if (await closeEvent(ev.event_id)) closed++;
        continue;
      }
      const guests = await getGuests(ev.event_id);
      for (const g of guests) {
        const due = reminderDue(
          { replied: g.replied, declined: g.stopped || g.answer === "no", remindersSent: g.reminders_sent, lastChaseAt: g.last_chase_at ?? ev.started_at },
          ev.gap_min, ev.close_at, now,
        );
        if (due) {
          await freshen();
          const dueAt = (g.last_chase_at ?? ev.started_at) + ev.gap_min * 60_000;
          const claimed = await q(
            `UPDATE guests SET reminders_sent=reminders_sent+1, last_chase_at=$4,
               reminder1_at = CASE WHEN reminders_sent=0 THEN $4 ELSE reminder1_at END
             WHERE event_id=$1 AND guest_id=$2 AND reminders_sent=$3 AND NOT replied RETURNING guest_id`,
            [ev.event_id, g.guest_id, g.reminders_sent, dueAt],
          );
          if (claimed.length) {
            const m = T.reminder(evT(ev), guT(g), due, ev.close_at);
            await enqueue({ event_id: ev.event_id, guest_id: g.guest_id, kind: due === 1 ? "reminder_1" : "reminder_2", to: g.email, ...m });
            reminders++;
            g.reminders_sent += 1;
            if (due === 1) g.reminder1_at = dueAt;
          }
        }
        if (g.vip && g.reminder1_at && vipSilenceAlertDue({ replied: g.replied, remindersSent: g.reminders_sent, reminder1At: g.reminder1_at, alerted: g.vip_silence_alerted }, ev.gap_min, ev.close_at, now)) {
          const claimed = await q(`UPDATE guests SET vip_silence_alerted=true WHERE event_id=$1 AND guest_id=$2 AND NOT vip_silence_alerted RETURNING guest_id`, [ev.event_id, g.guest_id]);
          if (claimed.length) {
            const m = T.vipSilenceHeadsUp(evT(ev), guT(g));
            await raiseAlert({ ev, guest_id: g.guest_id, type: "vip_silence", title: `VIP ${g.name} (${g.guest_id}) has not replied after the first reminder`, detail: m.body, needs_decision: false, mail: m });
          }
        }
      }
    } catch (e) {
      console.error("tick error for", ev.event_id, e);
    }
  }
  const flush = opts.flush === false ? null : await flushOutbox(40_000);
  const result = { events: events.length, reminders, closed, inbox, flush };
  // Heartbeat for the dashboard: a stale "last run" means the scheduler stopped.
  await q(
    `INSERT INTO scheduler_runs (name, last_at, source, detail) VALUES ('tick', $1, $2, $3)
     ON CONFLICT (name) DO UPDATE SET last_at = EXCLUDED.last_at, source = EXCLUDED.source, detail = EXCLUDED.detail`,
    [Date.now(), opts.source ?? "direct", JSON.stringify(result)],
  );
  return result;
}

// ---------------------------------------------------------------------------
// window close: one pass to decide every seat, then the host email
// ---------------------------------------------------------------------------

export async function closeEvent(eventId: string): Promise<boolean> {
  const claimed = await q<EventRow>(
    `UPDATE events SET status='closed', closed_at=$2 WHERE event_id=$1 AND status='running' RETURNING *`,
    [eventId, Date.now()],
  );
  if (claimed.length === 0) return false;
  const ev = claimed[0];
  const guests = await getGuests(eventId);

  // 1. VIP escalations (not replied, or still unclear). Host is told straight away.
  for (const g of guests) {
    if (g.vip && g.answer === "none" && !g.stopped) {
      await escalateVip(ev, g, g.replied ? "unclear" : "no_reply", g.replied ? "They replied but never gave a clear answer." : "No reply was received.");
    }
  }

  // 2. Seat everyone in a single pass.
  const seating = computeSeating(toSeatingGuests(guests), ev.capacity);

  // 3. VIPs alone exceed capacity: alert if not already alerted.
  if (seating.vipsExceedCapacity) {
    const c = await q(`UPDATE events SET vip_over_alerted=true WHERE event_id=$1 AND NOT vip_over_alerted RETURNING event_id`, [eventId]);
    if (c.length) {
      const m = T.vipOverCapacity(evT(ev), seating.vipSeatDemand, ev.capacity);
      await raiseAlert({ ev, guest_id: null, type: "vip_over_capacity", title: `VIPs exceed capacity (${seating.vipSeatDemand} seats wanted, ${ev.capacity} available)`, detail: m.body, needs_decision: false, mail: m });
    }
  }

  for (const l of seating.lines) {
    await updateGuest(eventId, l.guest_id, { final_status: l.status, final_seats: l.seats });
  }

  // 4. Dietary summary (seated guests only, related answers grouped by Gemini).
  const people: DietaryPerson[] = [];
  const byId = new Map(guests.map((g) => [g.guest_id, g]));
  for (const l of seating.lines) {
    if (l.status !== "ATTENDING") continue;
    const g = byId.get(l.guest_id)!;
    people.push({ own: g.dietary_own, plus_ones: g.dietary_pp, plus_one_count: l.seats - 1 });
  }
  const raw = people.flatMap((p) => [p.own, p.plus_ones]).filter((x): x is string => !!x);
  const map = await groupDietary(raw);
  const dietary = countDietary(people, map);

  const body = formatFinalHeadcountBody(seating.lines, dietary);
  await q(`UPDATE events SET final_body=$2, final_dietary=$3 WHERE event_id=$1`, [eventId, body, JSON.stringify(dietary)]);
  await enqueue({ event_id: eventId, guest_id: null, kind: "final_headcount", to: ev.host_email, subject: finalHeadcountSubject(eventId), body });

  // 5. Seat confirmations and waitlist notices (only now, after close).
  for (const l of seating.lines) {
    const g = byId.get(l.guest_id)!;
    if (g.stopped) continue;
    if (l.status === "ATTENDING") {
      await enqueue({ event_id: eventId, guest_id: g.guest_id, kind: "seat_confirmed", to: g.email, ...T.seatConfirmed(evT(ev), guT(g), l.seats) });
    } else if (l.status === "WAITLISTED") {
      await enqueue({ event_id: eventId, guest_id: g.guest_id, kind: "waitlist_notice", to: g.email, ...T.waitlistNotice(evT(ev), guT(g), { partySize: 1 + g.plus_ones, heldForHost: g.needs_host }) });
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// host decisions
// ---------------------------------------------------------------------------

export type Decision = "accept" | "decline" | "hold";

export async function decideAlert(alertId: number, decision: Decision): Promise<{ ok: boolean; message: string }> {
  const alert = (await q<AlertRow>(`SELECT * FROM alerts WHERE id=$1`, [alertId]))[0];
  if (!alert) return { ok: false, message: "Alert not found." };
  if (alert.status === "accepted" || alert.status === "declined") return { ok: false, message: `Already ${alert.status}.` };
  const ev = (await getEvent(alert.event_id))!;
  const guest = alert.guest_id ? await getGuest(alert.event_id, alert.guest_id) : null;
  const closed = ev.status === "closed";
  let message = "";

  if (decision === "hold") {
    await q(`UPDATE alerts SET status='held', resolved_at=NULL WHERE id=$1`, [alertId]);
    return { ok: true, message: "Held. It stays open until you accept or decline." };
  }

  if (guest) {
    if (decision === "decline") {
      await updateGuest(ev.event_id, guest.guest_id, { host_declined: true, needs_host: false, ...(closed ? { final_status: "DECLINED", final_seats: 0 } : {}) });
      message = `${guest.name} marked DECLINED.`;
    } else {
      const reading = (alert.payload as { reading?: ReplyReading } | null)?.reading;
      let patch: Partial<GuestDb> = { needs_host: false, host_declined: false };
      if (alert.type === "late_reply" && reading) {
        if (reading.status === "yes") {
          patch = { ...patch, answer: "yes", plus_ones: reading.plus_ones ?? 0, plus_basis: reading.plus_one_basis, dietary_own: reading.dietary_own, dietary_pp: reading.dietary_plus_ones, clear_at: Date.now() };
        } else if (reading.status === "no" || reading.status === "stop_contact") {
          patch = { ...patch, answer: "no", plus_ones: 0, stopped: reading.status === "stop_contact" || guest.stopped, ...(closed ? { final_status: "DECLINED", final_seats: 0 } : {}) };
          await updateGuest(ev.event_id, guest.guest_id, patch);
          await q(`UPDATE alerts SET status='accepted', resolved_at=$2 WHERE id=$1`, [alertId, Date.now()]);
          return { ok: true, message: `${guest.name} marked DECLINED.` };
        } else {
          await q(`UPDATE alerts SET status='accepted', resolved_at=$2 WHERE id=$1`, [alertId, Date.now()]);
          return { ok: true, message: "Accepted, but the reply was not a clear yes or no, so nothing changed." };
        }
      } else if (alert.type === "escalation") {
        patch = { ...patch, answer: "yes", plus_ones: guest.plus_ones, clear_at: Date.now() };
      } else if (guest.answer !== "yes" && reading?.status === "yes") {
        patch = { ...patch, answer: "yes" };
      }
      await updateGuest(ev.event_id, guest.guest_id, patch);
      if (closed) message = await placeAfterClose(ev, guest.guest_id);
      else message = `${guest.name} accepted; seats are decided when the window closes.`;
    }
  } else {
    message = "Noted.";
  }
  await q(`UPDATE alerts SET status=$2, resolved_at=$3 WHERE id=$1`, [alertId, decision === "accept" ? "accepted" : "declined", Date.now()]);
  return { ok: true, message };
}

/** After close the Final headcount has already gone out: seat into free space only, no reshuffle. */
async function placeAfterClose(ev: EventRow, guestId: string): Promise<string> {
  const guests = await getGuests(ev.event_id);
  const g = guests.find((x) => x.guest_id === guestId)!;
  if (g.answer !== "yes") return `${g.name} accepted, but has no "yes" answer to seat.`;
  const others = guests.filter((x) => x.guest_id !== guestId && x.final_status === "ATTENDING").reduce((s, x) => s + (x.final_seats ?? 0), 0);
  const free = ev.capacity - others;
  const party = 1 + g.plus_ones;
  if (party <= free) {
    await updateGuest(ev.event_id, guestId, { final_status: "ATTENDING", final_seats: party });
    await enqueue({ event_id: ev.event_id, guest_id: guestId, kind: "seat_confirmed", to: g.email, ...T.seatConfirmed(evT(ev), guT(g), party) });
    return `${g.name} seated (${party} seat${party === 1 ? "" : "s"}); seat confirmation sent. No second Final headcount is sent.`;
  }
  if (g.final_status === "ATTENDING") return `${g.name} keeps the original ${g.final_seats} seat(s); the new party size (${party}) does not fit.`;
  await updateGuest(ev.event_id, guestId, { final_status: "WAITLISTED", final_seats: 0 });
  await enqueue({ event_id: ev.event_id, guest_id: guestId, kind: "waitlist_notice", to: g.email, ...T.waitlistNotice(evT(ev), guT(g), { partySize: party }) });
  return `${g.name} waitlisted: only ${free} seat(s) free for a party of ${party}.`;
}

export async function deleteEvent(eventId: string) {
  await q(`DELETE FROM alerts WHERE event_id=$1`, [eventId]);
  await q(`DELETE FROM messages WHERE event_id=$1`, [eventId]);
  await q(`DELETE FROM guests WHERE event_id=$1`, [eventId]);
  await q(`DELETE FROM events WHERE event_id=$1`, [eventId]);
  await q(`DELETE FROM upload_log WHERE event_id=$1`, [eventId]);
}
