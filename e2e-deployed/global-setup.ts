import { request as pwRequest, type APIRequestContext, type FullConfig } from "@playwright/test";
import { cleanup, emailReply, replyAs, sweepStale, getState, gmailAccount, gmailAvailable, guestAddress, id, msgsOf, noteAddress, noteIsMock, outboxDrained, receivedCopy, SCHED, upload, type Msg } from "./prod";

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
    await sweepStale(ctx); // events from an earlier run that was killed before its teardown
    if (process.env.SKIP_SCHEDULED === "1") return;

    // The MAIL event first: its emailed decline must be in the inbox before reminder 1 (2 minutes).
    if (process.env.MAIL_MODE !== "stored" && gmailAvailable()) {
      await upload(ctx, { id: SCHED.mail, name: "Inbox Dinner", capacity: 4, guests: 5, vips: [4], gap: 2, window: 6 });
      await startMailEvent(ctx);
    }
    // Scheduled events. Guests are G001.. (see prod.ts eventFile for names). Every reply's reading
    // is checked here, so a misread fails setup by name instead of skewing the headcount later.
    await upload(ctx, { id: SCHED.main, name: "Scheduler Supper", capacity: 4, guests: 10, vips: [1], gap: 2, window: 8 });
    await upload(ctx, { id: SCHED.short, name: "Short Window", capacity: 4, guests: 1, gap: 1, window: 2 });
    await upload(ctx, { id: SCHED.vipcap, name: "VIP Crush", capacity: 2, guests: 4, vips: [1, 2, 3], gap: 2, window: 4 });
    const M = SCHED.main;
    // SCH (capacity 4). G001 (VIP) and G002 stay silent. The yes replies arrive in a different order
    // from the sheet, so reply order and sheet order give different seatings:
    //   reply order (right):  G006 1 + G004 3 = 4, exactly full; G003 (2) waitlisted
    //   sheet order (wrong):  G003 2, G004 (3) does not fit, G006 1 = 3
    await replyAs(ctx, M, "G006", "Yes, just me. I'm vegetarian.", { status: ["yes"], plus: 0 });
    await replyAs(ctx, M, "G004", "Yes, bringing 2 friends. All three of us are vegan.", { status: ["yes"], plus: 2 });
    await replyAs(ctx, M, "G003", "Yes, coming with my wife.", { status: ["yes"], plus: 1 });
    await replyAs(ctx, M, "G005", "Sorry, I can't make it.", { status: ["no"] });
    await replyAs(ctx, M, "G007", "Maybe, depends on work.", { status: ["maybe", "unclear"] }); // one clarification...
    await replyAs(ctx, M, "G007", "Hmm, what's the dress code?", { status: ["maybe", "unclear"] }); // ...still unclear
    await replyAs(ctx, M, "G008", "Yes, bringing my brother.", { status: ["yes"], plus: 1 }); // changes mind:
    await replyAs(ctx, M, "G008", "Sorry, plans changed, I can't come after all.", { status: ["no"] });
    await replyAs(ctx, M, "G009", "Please stop emailing me. Remove me from this list.", { status: ["stop_contact", "no"] });
    await replyAs(ctx, M, "G010", "Yes, just me.", { status: ["yes"], plus: 0 }); // yes, then asks to be left alone
    await replyAs(ctx, M, "G010", "Actually, please stop emailing me about this event.", { status: ["stop_contact", "no"] });
    // VIPCAP (capacity 2). The non-VIP G004 replies first; then three VIP couples. VIPs come first:
    // G001's couple takes both seats; G002, G003 and G004 are waitlisted and told so.
    await replyAs(ctx, SCHED.vipcap, "G004", "Yes, just me.", { status: ["yes"], plus: 0 });
    for (const g of ["G001", "G002", "G003"]) await replyAs(ctx, SCHED.vipcap, g, "Yes, coming with my wife.", { status: ["yes"], plus: 1 });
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
 * MAIL event (gap 2, window 6, capacity 4, VIP G004). Guests answer by email through Gmail, each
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
