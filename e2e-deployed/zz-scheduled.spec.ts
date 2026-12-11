import { test, expect } from "@playwright/test";
import { openEvent, openSection, openThread, threadKinds } from "../e2e/helpers";
import { eventOf, expectSentViaGmail, guestAddress, hostAddress, getState, gmailAvailable, gmailMessage, gmailSearch, isOurs, kindsOf, mailMode, receivedCopy, mailTo, noteAddress, noteIsMock, sendsMail, msgsOf, outboxDrained, outOf, reply, SCHED, type State } from "./prod";

// Scheduled behaviour on production, on the real clock: pg_cron calls /api/tick every 30 s and
// nothing here moves time. Each test waits (polling /api/state) for the backend, then checks.
// This file runs last, so most of the waiting has already happened. Tests are independent (no
// serial mode), so one failure does not hide the others; the one that changes data runs last.
//
// SCH: gap 2, window 8, capacity 4, VIP G001 (set up in global-setup.ts):
//   G001 VIP silent      -> R1, R2 (never a 3rd), VIP heads-up, ESCALATION, NO_REPLY
//   G002 silent          -> R1, R2 (never a 3rd), NO_REPLY
//   G006 yes, vegetarian -> 1st clear reply: ATTENDING 1
//   G004 yes +2, vegan   -> 2nd: ATTENDING 3 (exactly fills 4)
//   G003 yes +1          -> 3rd: does not fit: WAITLISTED, told so
//   G005 no · G008 yes then no · G009 stop · G010 yes then stop  -> DECLINED, nothing more
//   G007 maybe, then still unclear -> one clarification, NO_REPLY
const MIN = 60_000;
const GAP = 2 * MIN;
const WAIT = { timeout: 9 * MIN, intervals: [10_000] };
const M = SCHED.main;
const GUEST_LINES = [
  "G001 | NO_REPLY | 0",
  "G002 | NO_REPLY | 0",
  "G003 | WAITLISTED | 0",
  "G004 | ATTENDING | 3",
  "G005 | DECLINED | 0",
  "G006 | ATTENDING | 1",
  "G007 | NO_REPLY | 0",
  "G008 | DECLINED | 0",
  "G009 | DECLINED | 0",
  "G010 | DECLINED | 0",
];

async function closed(request: import("@playwright/test").APIRequestContext, eventId: string): Promise<State> {
  await expect.poll(async () => eventOf(await getState(request), eventId)?.event.status, { ...WAIT, message: `${eventId} closes` }).toBe("closed");
  // Mail queued at close is written in the same tick; give the outbox one more pass.
  await expect.poll(async () => msgsOf(await getState(request), eventId).filter((m) => m.delivery === "queued" || m.delivery === "sending").length, WAIT).toBe(0);
  return getState(request);
}
const outKinds = (s: State, ev: string, g: string) => msgsOf(s, ev, g).filter((m) => m.direction === "out").map((m) => m.kind);

/** The Final headcount body, split into its three parts. */
function finalParts(body: string) {
  const [guests, rest = ""] = body.split("\n\nTotal headcount");
  const total = ("Total headcount" + rest).split("\n")[0];
  const diet = (rest.split("Dietary requirements:\n")[1] ?? "").split("\n").filter(Boolean);
  return { guests, total, diet };
}

test.describe("scheduled (pg_cron, real time)", () => {
  test.beforeEach(() => test.setTimeout(11 * MIN));

  test("[R12] /api/tick refuses callers without the cron secret", async ({ request }) => {
    expect((await request.get("/api/tick")).status()).toBe(401);
    expect((await request.post("/api/tick")).status()).toBe(401);
    expect((await request.post("/api/tick", { headers: { authorization: "Bearer wrong" } })).status()).toBe(401);
  });

  test("pg_cron keeps ticking: the heartbeat moves forward and is under a minute old", async ({ request }) => {
    const first = (await getState(request)).scheduler!;
    expect(first.source).toBe("pg_cron");
    await expect.poll(async () => (await getState(request)).scheduler!.lastAt, { timeout: 75_000, intervals: [5_000] }).toBeGreaterThan(first.lastAt);
    const s = await getState(request);
    expect(s.now - s.scheduler!.lastAt).toBeLessThan(MIN);
  });

  test("[R03] reminder 1 goes to the silent guests one gap after the invitation, and to nobody who replied", async ({ page, request }) => {
    await expect.poll(async () => kindsOf(await getState(request), M, "G002"), WAIT).toContain("reminder_1");
    const s = await getState(request);
    const ev = eventOf(s, M)!.event;
    for (const g of ["G001", "G002"]) {
      const r1 = msgsOf(s, M, g).find((m) => m.kind === "reminder_1")!;
      expect(r1.created_at - ev.started_at, `${g} reminder 1 not before the gap`).toBeGreaterThanOrEqual(GAP);
    }
    for (const g of ["G003", "G004", "G005", "G006", "G007", "G008", "G009", "G010"]) expect(kindsOf(s, M, g).filter((k) => k.startsWith("reminder")), g).toEqual([]);
    await openThread(page, M, "G002");
    expect(await threadKinds(page)).toContain("reminder 1");
  });

  test("[R03] reminder 2 comes one gap later, and never a third although one would still fit before the close", async ({ request }) => {
    const s = await closed(request, M);
    const ev = eventOf(s, M)!.event;
    expect(ev.started_at + 3 * GAP, "a third reminder would have been due before the close").toBeLessThan(ev.close_at);
    for (const g of ["G001", "G002"]) {
      const ms = msgsOf(s, M, g);
      expect(ms.filter((m) => m.kind.startsWith("reminder")).map((m) => m.kind), g).toEqual(["reminder_1", "reminder_2"]);
      const r2 = ms.find((m) => m.kind === "reminder_2")!;
      expect(r2.created_at - ev.started_at, `${g} reminder 2 not before two gaps`).toBeGreaterThanOrEqual(2 * GAP);
      expect(r2.created_at).toBeLessThan(ev.close_at);
    }
  });

  test("[R03] when reminder 2 would land on the close it is not sent; the progress strip says so", async ({ page, request }) => {
    const s = await closed(request, SCHED.short);
    expect(kindsOf(s, SCHED.short, "G001").filter((k) => k.startsWith("reminder"))).toEqual(["reminder_1"]);
    expect(eventOf(s, SCHED.short)!.event.warnings.join(" ")).toContain("only one reminder will go out");
    await openEvent(page, SCHED.short);
    await expect(page.getByRole("list", { name: "Progress" }).getByRole("listitem").filter({ hasText: "Reminder 2" })).toContainText("Would land after the close: not sent");
    await openSection(page, "Final headcount");
    await expect(page.locator(".finalview pre.mono, pre.mono").first()).toContainText("G001 | NO_REPLY | 0");
  });

  test("[R04] decliners and guests who asked to stop get nothing after their reply, through the close", async ({ request }) => {
    const s = await closed(request, M);
    expect(outKinds(s, M, "G005"), "no").toEqual(["invitation"]);
    expect(outKinds(s, M, "G009"), "stop").toEqual(["invitation"]);
    expect(outKinds(s, M, "G010"), "yes, then stop").toEqual(["invitation", "reply_received"]);
    expect(outKinds(s, M, "G008"), "yes, then no").toEqual(["invitation", "reply_received"]);
    for (const g of ["G005", "G008", "G009", "G010"]) expect(eventOf(s, M)!.lines.find((l) => l.guest_id === g), g).toMatchObject({ status: "DECLINED", seats: 0 });
  });

  test("[R05] still unclear after the one clarification counts as not attending", async ({ page, request }) => {
    const s = await closed(request, M);
    expect(kindsOf(s, M, "G007").filter((k) => k === "clarification")).toHaveLength(1);
    expect(eventOf(s, M)!.lines.find((l) => l.guest_id === "G007")).toMatchObject({ status: "NO_REPLY", seats: 0 });
    await openThread(page, M, "G007");
    await expect(page.locator(".msg .meta").filter({ hasText: "clarification" })).toHaveCount(1);
  });

  test("[R06][R07] seats go in reply order, not sheet order; plus-ones fill capacity exactly; the party that does not fit is waitlisted and told", async ({ page, request }) => {
    const s = await closed(request, M);
    const ev = eventOf(s, M)!;
    expect(ev.seatsUsed, "exactly the capacity, never more").toBe(4);
    expect(ev.lines.find((l) => l.guest_id === "G006")).toMatchObject({ status: "ATTENDING", seats: 1 });
    expect(ev.lines.find((l) => l.guest_id === "G004")).toMatchObject({ status: "ATTENDING", seats: 3 });
    expect(ev.lines.find((l) => l.guest_id === "G003"), "replied last, does not fit").toMatchObject({ status: "WAITLISTED", seats: 0 });
    expect(outOf(s, M, "G006", "seat_confirmed")).toHaveLength(1);
    expect(outOf(s, M, "G004", "seat_confirmed")).toHaveLength(1);
    expect(outOf(s, M, "G003", "waitlist_notice")).toHaveLength(1);
    expect(kindsOf(s, M, "G003")).not.toContain("seat_confirmed");
    for (const g of ["G001", "G002", "G005", "G007", "G008", "G009", "G010"]) expect(kindsOf(s, M, g).filter((k) => k === "seat_confirmed" || k === "waitlist_notice"), g).toEqual([]);
    await openThread(page, M, "G003");
    await expect(page.getByText(`[${M}] You're on the waitlist`)).toBeVisible();
  });

  test("[R07][R06] over capacity, VIPs come first: a non-VIP who replied first is displaced, and everyone who does not fit is told", async ({ page, request }) => {
    const V = SCHED.vipcap;
    const s = await closed(request, V);
    const ev = eventOf(s, V)!;
    expect(ev.seatsUsed).toBe(2);
    expect(ev.lines.find((l) => l.guest_id === "G001"), "first VIP couple").toMatchObject({ status: "ATTENDING", seats: 2 });
    for (const g of ["G002", "G003", "G004"]) {
      expect(ev.lines.find((l) => l.guest_id === g), g).toMatchObject({ status: "WAITLISTED", seats: 0 });
      expect(outOf(s, V, g, "waitlist_notice"), g).toHaveLength(1);
    }
    expect(outOf(s, V, "G001", "seat_confirmed")).toHaveLength(1);
    // The host hears straight away (before the close) that VIP demand alone exceeds capacity: once.
    const over = s.alerts.filter((a) => a.event_id === V && a.type === "vip_over_capacity");
    expect(over).toHaveLength(1);
    expect(over[0].title).toMatch(/^VIPs exceed capacity \((\d+) seats wanted, 2 available\)$/);
    expect(over[0].created_at).toBeLessThan(ev.event.close_at);
    // [R08] every VIP replied, so nobody is escalated.
    expect(msgsOf(s, V, null).filter((m) => m.subject.includes("ESCALATION"))).toEqual([]);
    await openThread(page, V, "Host inbox");
    await expect(page.locator(".msg .subj").filter({ hasText: `[${V}] Host decision needed: VIPs exceed capacity` })).toHaveCount(1);
  });

  test("[R08] the silent VIP: a heads-up after reminder 1 and before the close, then a separate ESCALATION email straight after the close; not counted", async ({ page, request }) => {
    const s = await closed(request, M);
    const ev = eventOf(s, M)!.event;
    const heads = s.alerts.filter((a) => a.event_id === M && a.type === "vip_silence");
    expect(heads).toHaveLength(1);
    expect(heads[0].title).toBe("VIP Aarav Mehta (G001) has not replied after the first reminder");
    expect(heads[0].created_at).toBeLessThan(ev.close_at);
    const esc = msgsOf(s, M, null).filter((m) => m.subject === `[${M}] ESCALATION [G001]`);
    expect(esc).toHaveLength(1);
    expect(esc[0].to_addr).toBe(hostAddress(M));
    expect(esc[0].kind).not.toBe("final_headcount"); // a separate email
    expect(esc[0].created_at - ev.closed_at!, "sent straight away at the close").toBeGreaterThanOrEqual(0);
    expect(esc[0].created_at - ev.closed_at!).toBeLessThan(MIN);
    expect(eventOf(s, M)!.lines.find((l) => l.guest_id === "G001")).toMatchObject({ status: "NO_REPLY", seats: 0 });
    await page.goto("/#/attention");
    await expect(page.locator("main").getByText(/ESCALATION: VIP Aarav Mehta \(G001\) did not reply/).first()).toBeVisible();
  });

  test("[R09] exactly one Final headcount to the host: every guest line in sheet order, the total, and each dietary count", async ({ page, request }) => {
    const s = await closed(request, M);
    const finals = outOf(s, M, null, "final_headcount");
    expect(finals).toHaveLength(1);
    expect(finals[0].subject).toBe(`[${M}] Final headcount`);
    expect(finals[0].to_addr).toBe(hostAddress(M)); // the host_email in the sheet
    const p = finalParts(finals[0].body);
    expect(p.guests, "one line per guest, nothing else").toBe(GUEST_LINES.join("\n"));
    expect(p.total).toBe("Total headcount (including plus-ones): 4");
    // Seated guests only: G006 vegetarian (1), G004's party all vegan (3). G003 is waitlisted: not counted.
    expect(p.diet.map((l) => l.toLowerCase()).sort()).toEqual(["vegan: 3", "vegetarian: 1"]);
    await openThread(page, M, "Host inbox");
    const body = page.locator(".msg").filter({ has: page.locator(".subj", { hasText: `[${M}] Final headcount` }) }).locator(".body");
    await expect(body).toContainText("Total headcount (including plus-ones): 4");
  });

  test("the closed event shows final on the seat map, Closed in the header and every step done", async ({ page, request }) => {
    await closed(request, M);
    await openEvent(page, M);
    await expect(page.locator(".count span")).toContainText("final");
    await expect(page.locator(".count b")).toHaveText("4");
    await expect(page.locator(".evheader .when")).toContainText("Closed");
    await expect(page.locator(".evheader .when")).toContainText(`[${M}] Final headcount sent to ${hostAddress(M)}`);
    await expect(page.getByRole("list", { name: "Progress" }).locator(".step.done")).toHaveCount(5);
    await expect(page.getByText(/^Ready to send/)).toBeVisible();
    await page.goto("/");
    const row = page.getByRole("list", { name: "All events" }).getByRole("listitem").filter({ hasText: M });
    await expect(row).toContainText("Closed");
    await expect(row).toContainText("Final headcount sent");
  });

  test("[R10][R11] after the full run every email's subject starts with the event id and goes only to an address in the sheet", async ({ page, request }) => {
    const s = await closed(request, M);
    const allowed = new Set([hostAddress(M), ...Array.from({ length: 10 }, (_, i) => guestAddress(M, i + 1))]); // exactly the sheet's addresses
    const out = msgsOf(s, M).filter((m) => m.direction === "out");
    expect(out.length).toBeGreaterThan(20);
    for (const m of out) {
      expect(m.subject.startsWith(`[${M}]`), m.subject).toBe(true);
      expect(allowed.has(m.to_addr ?? ""), `${m.kind} to ${m.to_addr}`).toBe(true);
      if (m.guest_id) expect(m.to_addr, `${m.kind} for ${m.guest_id} goes to that guest`).toBe(guestAddress(M, m.guest_id));
      else expect(m.to_addr).toBe(hostAddress(M));
    }
    await openThread(page, M, "Host inbox");
    await expect(page.locator('nav[aria-label="Threads"] button')).toHaveCount(11); // 10 guests + host: no caterer thread
  });

  test("[R12] ticks keep coming after the close, yet nothing is sent twice", async ({ request }) => {
    const s0 = await closed(request, M);
    const since = s0.scheduler!.lastAt;
    // Wait for two more ticks after the close was observed.
    await expect.poll(async () => (await getState(request)).scheduler!.lastAt, { timeout: 75_000, intervals: [5_000] }).toBeGreaterThan(since);
    const mid = (await getState(request)).scheduler!.lastAt;
    await expect.poll(async () => (await getState(request)).scheduler!.lastAt, { timeout: 75_000, intervals: [5_000] }).toBeGreaterThan(mid);
    const s = await getState(request);
    const host = msgsOf(s, M, null);
    expect(host.filter((m) => m.kind === "final_headcount")).toHaveLength(1);
    expect(host.filter((m) => m.subject.includes("ESCALATION [G001]"))).toHaveLength(1);
    for (const g of ["G004", "G006"]) expect(kindsOf(s, M, g).filter((k) => k === "seat_confirmed"), g).toHaveLength(1);
    expect(kindsOf(s, M, "G003").filter((k) => k === "waitlist_notice")).toHaveLength(1);
  });

  test("[R11] every email this run produced went exactly where the mode says: the sheet's address (live), the redirect inbox (mock), or nowhere (stored)", async ({ request }) => {
    for (const ev of [M, SCHED.short, SCHED.vipcap]) await closed(request, ev);
    const s = await getState(request);
    const ours = s.messages.filter((m) => m.direction === "out" && isOurs(m.event_id));
    expect(ours.length).toBeGreaterThan(30);
    for (const m of ours) {
      const what = `${m.event_id} ${m.guest_id ?? "host"} ${m.kind}`;
      if (mailMode() === "stored") {
        expect(m.delivery, what).toBe("not_delivered");
      } else if (mailMode() === "gmail-mock") {
        expect(m.delivery, `${what}: ${m.delivery_note}`).toBe("sent");
        expect(noteIsMock(m.delivery_note) && noteAddress(m.delivery_note), what).toBe(mailTo());
      } else {
        // Live: delivered to exactly the address the sheet gave this guest or host, nobody else.
        expect(m.delivery, `${what}: ${m.delivery_note}`).toBe("sent");
        const sheet = m.guest_id ? guestAddress(m.event_id, m.guest_id) : hostAddress(m.event_id);
        expect(m.to_addr, what).toBe(sheet);
        expect(noteAddress(m.delivery_note), `${what}: ${m.delivery_note}`).toBe(sheet.toLowerCase());
      }
    }
  });

  // Changes data (G002 gets a late answer), so it runs after everything that reads SCH.
  test("a reply after the close becomes a host decision; accepting it places the guest: full venue, so waitlisted and told", async ({ page, request }) => {
    await closed(request, M);
    await reply(request, M, "G002", "So sorry for the delay, I can come after all, just me.");
    const late = (await getState(request)).alerts.find((a) => a.event_id === M && a.guest_id === "G002" && a.type === "late_reply");
    expect(late?.title).toBe("Late reply from Bhavna Shah (G002)");
    await openEvent(page, M);
    const it = page.locator(".attention .att-item").filter({ hasText: "Late reply from Bhavna Shah (G002)" });
    await expect(it).toBeVisible();
    await it.getByRole("button", { name: "Accept" }).click();
    await expect(it).toHaveCount(0);
    // All 4 seats are taken, so the late guest is waitlisted (never over capacity) and told so.
    await expect.poll(async () => outOf(await getState(request), M, "G002", "waitlist_notice").length).toBe(1);
    const s = await getState(request);
    expect(kindsOf(s, M, "G002")).not.toContain("seat_confirmed");
    expect(eventOf(s, M)!.seatsUsed).toBe(4);
  });
});

// The MAIL event's close, through Gmail. Its guests answered by email (see email.spec.ts).
test.describe("scheduled email through Gmail", () => {
  test.skip(() => !sendsMail() || !gmailAvailable(), "the deployment stores mail, or no Gmail credentials for the tests");
  test.beforeEach(() => test.setTimeout(11 * MIN));
  const E = SCHED.mail;

  test("[R09] at the close the host's Final headcount arrives by Gmail with the exact lines, total and dietary count", async ({ request }) => {
    await closed(request, E);
    await outboxDrained(request, E);
    const s = await getState(request);
    const finals = outOf(s, E, null, "final_headcount");
    expect(finals).toHaveLength(1);
    expect(finals[0].to_addr).toBe(hostAddress(E));
    const g = await expectSentViaGmail(finals[0], E);
    const p = finalParts(g.body.replace(/\r\n/g, "\n").replace(/^[\s\S]*?(?=G001 \|)/, ""));
    expect(p.guests).toBe(["G001 | ATTENDING | 2", "G002 | DECLINED | 0", "G003 | NO_REPLY | 0", "G004 | NO_REPLY | 0", "G005 | ATTENDING | 1"].join("\n"));
    expect(p.total).toBe("Total headcount (including plus-ones): 3");
    expect(p.diet.map((l) => l.toLowerCase().trim())).toEqual(["vegan: 1"]); // the sister only: G001 named no need of her own
  });

  test("[R08][R07] the silent VIP's ESCALATION and the seat confirmations arrive by Gmail; nobody else gets seat mail", async ({ request }) => {
    await closed(request, E);
    await outboxDrained(request, E);
    const s = await getState(request);
    const esc = msgsOf(s, E, null).filter((m) => m.subject === `[${E}] ESCALATION [G004]`);
    expect(esc).toHaveLength(1);
    await expectSentViaGmail(esc[0], E);
    for (const gid of ["G001", "G005"]) {
      const c = outOf(s, E, gid, "seat_confirmed");
      expect(c, gid).toHaveLength(1);
      const g = await expectSentViaGmail(c[0], E);
      expect(g.headers["in-reply-to"], `${gid} seat mail is threaded`).toBeTruthy();
    }
    for (const gid of ["G002", "G003", "G004"]) expect(kindsOf(s, E, gid), gid).not.toContain("seat_confirmed");
    expect(kindsOf(s, E, "G003").filter((k) => k.startsWith("reminder"))).toEqual(["reminder_1", "reminder_2"]);
  });

  test("[R12] Gmail holds exactly the emails the app recorded: none missing, none sent twice", async ({ request }) => {
    await closed(request, E);
    await outboxDrained(request, E);
    const s = await getState(request);
    const sent = msgsOf(s, E).filter((m) => m.direction === "out");
    // Each recorded email has its own copy in the mailbox (the sender's, or the recipient's inbox in live mode).
    const copies: string[] = [];
    for (const m of sent) {
      const c = await receivedCopy(m);
      expect(c, `${m.kind} ${m.guest_id ?? "host"} is in Gmail`).not.toBeNull();
      copies.push(c!.id);
    }
    expect(new Set(copies).size, "each email has its own Gmail message").toBe(copies.length);
    const inGmail = await gmailSearch(E);
    // Every other Gmail message on this event is a guest's reply ("Re: ..."), never a second copy.
    const extra = inGmail.filter((id) => !copies.includes(id));
    for (const id of extra) expect((await gmailMessage(id)).headers.subject).toMatch(/^Re: /);
    expect(extra.length).toBe(5); // G001, G002, G003 (auto-reply), G005 twice
  });
});
