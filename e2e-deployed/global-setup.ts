import { request as pwRequest, type APIRequestContext, type FullConfig } from "@playwright/test";
import { cleanup, emailReply, getState, gmailAccount, gmailAvailable, guestAddress, id, msgsOf, noteAddress, noteIsMock, outboxDrained, receivedCopy, reply, SCHED, upload, type Msg } from "./prod";

// Runs once before any spec.
// 1. Mail gate: one probe invitation decides the mail mode.
//    - every message "not delivered"            -> MAIL_MODE=stored (no mail driver)
//    - "delivered to X (mock) via Gmail"        -> MAIL_MODE=gmail-mock, MAIL_TO=X (redirect inbox)
//    - "delivered to <sheet address> via Gmail" -> MAIL_MODE=gmail-live (MAIL_LIVE=1), allowed only
//      when every sheet address is a plus-address of the tests' own Gmail inbox (TEST_INBOX)
//    - anything else                            -> the run stops here, before more mail is made
// 2. Starts the scheduled events. Production has no clock control (the test route answers 404), so
//    reminders and the close run on real time, driven by pg_cron every 30 s. Creating them first
//    lets their clocks run while the other specs do; the scheduled specs check them last.
// 3. In gmail-mock mode, also starts the MAIL event, whose guests answer by email through Gmail.
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL!;
  const ctx = await pwRequest.newContext({ baseURL });
  try {
    await mailGate(ctx);
    if (process.env.SKIP_SCHEDULED === "1") return;

    // The MAIL event first: its emailed decline must be in the inbox before reminder 1 (1 minute).
    if (process.env.MAIL_MODE !== "stored" && gmailAvailable()) {
      await upload(ctx, { id: SCHED.mail, name: "Inbox Dinner", capacity: 4, guests: 5, vips: [4], gap: 1, window: 4 });
      await startMailEvent(ctx);
    }
    // Scheduled events. Guests are G001.. (see e2e/helpers eventFile for names).
    await upload(ctx, { id: SCHED.main, name: "Scheduler Supper", capacity: 4, guests: 8, vips: [1], gap: 1, window: 3 });
    await upload(ctx, { id: SCHED.short, name: "Short Window", capacity: 4, guests: 1, gap: 1, window: 2 });
    await upload(ctx, { id: SCHED.vipcap, name: "VIP Crush", capacity: 2, guests: 3, vips: [1, 2, 3], gap: 1, window: 3 });
    // G001 (VIP) and G002 stay silent. Seating order is the order of clear replies.
    await reply(ctx, SCHED.main, "G003", "Yes, coming with my wife."); // 2 seats
    await reply(ctx, SCHED.main, "G004", "Yes, bringing 2 friends."); // 3 seats: only 2 left, waitlisted
    await reply(ctx, SCHED.main, "G005", "Sorry, I can't make it."); // declined
    await reply(ctx, SCHED.main, "G006", "Yes, just me."); // 1 seat
    await reply(ctx, SCHED.main, "G007", "Maybe, depends on work."); // one clarification...
    await reply(ctx, SCHED.main, "G007", "Hmm, what's the dress code?"); // ...still unclear: not attending
    await reply(ctx, SCHED.main, "G008", "Yes, bringing my brother."); // changes mind:
    await reply(ctx, SCHED.main, "G008", "Sorry, plans changed, I can't come after all."); // declined
    for (const g of ["G001", "G002", "G003"]) await reply(ctx, SCHED.vipcap, g, "Yes, coming with my wife.");
  } catch (e) {
    // Playwright skips global teardown when setup fails: clean up whatever setup already created.
    await cleanup(baseURL).catch(() => {});
    throw e;
  } finally {
    await ctx.dispose();
  }
}

async function mailGate(ctx: APIRequestContext) {
  // Sheet addresses are plus-addresses of the Gmail account the tests can read (see prod.ts).
  if (gmailAvailable()) process.env.TEST_INBOX = await gmailAccount();
  const probe = id("PROBE");
  await upload(ctx, { id: probe, name: "Mail Safety Probe", capacity: 2, guests: 1, gap: 60, window: 120 });
  let out: Msg[] = [];
  for (let i = 0; i < 40; i++) {
    out = msgsOf(await getState(ctx), probe).filter((m) => m.direction === "out");
    if (out.length && out.every((m) => m.delivery !== "queued" && m.delivery !== "sending")) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  await ctx.delete(`/api/events/${probe}`);
  const notes = out.map((m) => `${m.delivery}: ${m.delivery_note ?? ""}`);
  const stop = (why: string) => {
    throw new Error(`Mail gate: ${why}. Probe invitation ${JSON.stringify(notes)}. Not running the suite.`);
  };
  if (!out.length) stop("the probe produced no invitation");
  if (out.every((m) => m.delivery === "not_delivered")) {
    process.env.MAIL_MODE = "stored";
    return;
  }
  if (!out.every((m) => m.delivery === "sent")) stop("the probe invitation was not delivered");
  // Read the address out of each delivery note, whatever this build's wording is.
  const to = out.map((m) => noteAddress(m.delivery_note));
  if (out.every((m, i) => noteIsMock(m.delivery_note) && to[i] && to[i] === to[0])) {
    process.env.MAIL_MODE = "gmail-mock";
    process.env.MAIL_TO = to[0]!;
    return;
  }
  // Live: mail goes to the sheet's addresses. Safe only when those are the test inbox's own.
  if (!process.env.TEST_INBOX) stop("this deployment emails the addresses in the sheet, and the tests have no Gmail inbox of their own to use (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GMAIL_REFRESH_TOKEN)");
  if (!to.every((t, i) => t && t === out[i].to_addr?.toLowerCase() && t === guestAddress(probe, 1).toLowerCase())) stop("the delivery note names an address other than the sheet's");
  process.env.MAIL_MODE = "gmail-live";
}

/**
 * MAIL event (gap 1, window 4, capacity 4, VIP G004). Guests answer by email through Gmail, each
 * From their own sheet address:
 *   G001 "Yes, I'll come with my sister. She is vegan."  -> read from the inbox, seated with 2
 *   G002 "Sorry, can't make it, thanks."                -> declined, no reminders
 *   G003 an out-of-office auto-reply                     -> ignored: still silent, gets reminders
 *   G005 "Maybe, I'll know by Friday."                   -> clarification email (answered later
 *                                                           by email in email.spec.ts)
 *   G004 (VIP) silent                                    -> heads-up, then ESCALATION at close
 */
async function startMailEvent(ctx: APIRequestContext) {
  const ev = SCHED.mail;
  await outboxDrained(ctx, ev, 90_000); // invitations sent, so each has its Gmail thread and Message-ID
  // Wait until each invitation has arrived in the guest's inbox: the reply threads onto what arrived.
  const inv: Record<string, Msg> = {};
  for (const g of ["G001", "G002", "G003", "G005"]) {
    for (let i = 0; i < 45 && !inv[g]; i++) {
      const m = msgsOf(await getState(ctx), ev, g).find((x) => x.kind === "invitation" && x.delivery === "sent");
      if (m && (await receivedCopy(m))?.headers["message-id"]) inv[g] = m;
      else await new Promise((r) => setTimeout(r, 2000));
    }
    if (!inv[g]) throw new Error(`${ev} ${g}: the invitation did not arrive in the guest's inbox within 90 s`);
  }
  await emailReply(inv.G001, "Yes, I'll come with my sister. She is vegan.");
  await emailReply(inv.G002, "Sorry, can't make it, thanks.");
  await emailReply(inv.G003, "I am out of the office until Monday with limited access to email.", { auto: true });
  await emailReply(inv.G005, "Maybe, I'll know by Friday.");
}
