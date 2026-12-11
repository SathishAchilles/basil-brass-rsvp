import { test, expect } from "@playwright/test";
import { openEvent, openSection, openThread, threadKinds } from "../e2e/helpers";
import { eventOf, expectSentViaGmail, guestAddress, hostAddress, getState, gmailAvailable, gmailMessage, gmailSearch, isOurs, kindsOf, mailMode, receivedCopy, mailTo, noteAddress, noteIsMock, sendsMail, msgsOf, outboxDrained, outOf, reply, SCHED, type State } from "./prod";

// Scheduled behaviour on production, on the real clock. Global setup created the events with a
// 1-minute gap and a 2- or 3-minute window, and pg_cron calls /api/tick every 30 s. Nothing here
// moves time: each test waits (polling /api/state) for the backend to do the work, then checks
// the result in the browser. This file runs last, so most of the waiting has already happened.
test.describe.configure({ mode: "serial" });
const MIN = 60_000;
const WAIT = { timeout: 7 * MIN, intervals: [10_000] };
const M = SCHED.main;

async function closed(request: import("@playwright/test").APIRequestContext, eventId: string): Promise<State> {
  await expect.poll(async () => eventOf(await getState(request), eventId)?.event.status, { ...WAIT, message: `${eventId} closes` }).toBe("closed");
  // Mail queued at close is written in the same tick; give the outbox one more pass.
  await expect.poll(async () => msgsOf(await getState(request), eventId).filter((m) => m.delivery === "queued" || m.delivery === "sending").length, WAIT).toBe(0);
  return getState(request);
}

test.describe("scheduled (pg_cron, real time)", () => {
  test.beforeEach(() => test.setTimeout(9 * MIN));

  test("/api/tick refuses callers without the cron secret", async ({ request }) => {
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

  test("reminder 1 goes to silent guests one gap after the invitation, never to guests who replied", async ({ page, request }) => {
    await expect.poll(async () => kindsOf(await getState(request), M, "G002"), WAIT).toContain("reminder_1");
    const s = await getState(request);
    const ev = eventOf(s, M)!.event;
    for (const g of ["G001", "G002"]) {
      const r1 = msgsOf(s, M, g).find((m) => m.kind === "reminder_1")!;
      expect(r1.created_at - ev.started_at, `${g} reminder 1 not before the gap`).toBeGreaterThanOrEqual(MIN);
    }
    for (const g of ["G003", "G004", "G005", "G006", "G007", "G008"]) expect(kindsOf(s, M, g).filter((k) => k.startsWith("reminder")), g).toEqual([]);
    await openThread(page, M, "G002");
    expect(await threadKinds(page)).toContain("reminder 1");
  });

  test("reminder 2 follows one gap later, then nothing more through the close", async ({ request }) => {
    const s = await closed(request, M);
    for (const g of ["G001", "G002"]) {
      const ms = msgsOf(s, M, g);
      expect(ms.filter((m) => m.kind.startsWith("reminder")).map((m) => m.kind), g).toEqual(["reminder_1", "reminder_2"]);
      const r1 = ms.find((m) => m.kind === "reminder_1")!;
      const r2 = ms.find((m) => m.kind === "reminder_2")!;
      expect(r2.created_at - r1.created_at, `${g} reminder 2 a gap after reminder 1`).toBeGreaterThanOrEqual(MIN - 30_000); // due times are exact; ticks land within 30 s
      expect(r2.created_at).toBeLessThan(eventOf(s, M)!.event.close_at);
    }
  });

  test("the silent VIP raises a host heads-up after reminder 1, before the close", async ({ page, request }) => {
    const s = await closed(request, M);
    const heads = s.alerts.filter((a) => a.event_id === M && a.type === "vip_silence");
    expect(heads).toHaveLength(1);
    expect(heads[0].title).toBe("VIP Aarav Mehta (G001) has not replied after the first reminder");
    expect(heads[0].created_at).toBeLessThan(eventOf(s, M)!.event.close_at + 30_000);
    await openThread(page, M, "Host inbox");
    await expect(page.locator(".msg .subj").filter({ hasText: `[${M}] VIP heads-up: Aarav Mehta (G001) has not replied` })).toHaveCount(1);
  });

  test("at the close the host gets the Final headcount with exact lines and total", async ({ page, request }) => {
    const s = await closed(request, M);
    const finals = msgsOf(s, M, null).filter((m) => m.kind === "final_headcount");
    expect(finals).toHaveLength(1);
    expect(finals[0].subject).toBe(`[${M}] Final headcount`);
    expect(finals[0].to_addr).toBe(hostAddress(M)); // the host_email in the sheet
    await openThread(page, M, "Host inbox");
    const body = page.locator(".msg").filter({ has: page.locator(".subj", { hasText: `[${M}] Final headcount` }) }).locator(".body");
    for (const line of ["G001 | NO_REPLY | 0", "G002 | NO_REPLY | 0", "G003 | ATTENDING | 2", "G004 | WAITLISTED | 0", "G005 | DECLINED | 0", "G006 | ATTENDING | 1", "G007 | NO_REPLY | 0", "G008 | DECLINED | 0", "Total headcount (including plus-ones): 3"]) {
      await expect(body).toContainText(line);
    }
  });

  test("the silent VIP is escalated in a separate email and on Needs attention", async ({ page, request }) => {
    const s = await closed(request, M);
    expect(msgsOf(s, M, null).filter((m) => m.subject.includes(`ESCALATION [G001]`))).toHaveLength(1);
    await page.goto("/#/attention");
    await expect(page.locator("main").getByText(/ESCALATION: VIP Aarav Mehta \(G001\) did not reply/).first()).toBeVisible();
  });

  test("attendees get a seat confirmation and the party that did not fit gets a waitlist notice", async ({ page, request }) => {
    const s = await closed(request, M);
    expect(kindsOf(s, M, "G003")).toContain("seat_confirmed");
    expect(kindsOf(s, M, "G006")).toContain("seat_confirmed");
    expect(kindsOf(s, M, "G004")).toContain("waitlist_notice");
    expect(kindsOf(s, M, "G004")).not.toContain("seat_confirmed");
    for (const g of ["G001", "G002", "G005", "G007", "G008"]) expect(kindsOf(s, M, g), g).not.toContain("seat_confirmed");
    await openThread(page, M, "G004");
    await expect(page.getByText(`[${M}] You're on the waitlist`)).toBeVisible();
  });

  test("the closed event shows final on the seat map, Closed in the header and every step done", async ({ page, request }) => {
    await closed(request, M);
    await openEvent(page, M);
    await expect(page.locator(".count span")).toContainText("final");
    await expect(page.locator(".count b")).toHaveText("3");
    await expect(page.locator(".evheader .when")).toContainText("Closed");
    await expect(page.locator(".evheader .when")).toContainText(`[${M}] Final headcount sent to ${hostAddress(M)}`);
    await expect(page.getByRole("list", { name: "Progress" }).locator(".step.done")).toHaveCount(5);
    await expect(page.getByText(/^Ready to send/)).toBeVisible();
    await page.goto("/");
    const row = page.getByRole("list", { name: "All events" }).getByRole("listitem").filter({ hasText: M });
    await expect(row).toContainText("Closed");
    await expect(row).toContainText("Final headcount sent");
  });

  test("a reply after the close becomes a host decision; accepting it confirms the seat", async ({ page, request }) => {
    await closed(request, M);
    await reply(request, M, "G002", "So sorry for the delay, I can come after all, just me.");
    const late = (await getState(request)).alerts.find((a) => a.event_id === M && a.guest_id === "G002" && a.type === "late_reply");
    expect(late?.title).toBe("Late reply from Bhavna Shah (G002)");
    await openEvent(page, M);
    const it = page.locator(".attention .att-item").filter({ hasText: "Late reply from Bhavna Shah (G002)" });
    await expect(it).toBeVisible();
    await it.getByRole("button", { name: "Accept" }).click();
    await expect(it).toHaveCount(0);
    await expect.poll(async () => kindsOf(await getState(request), M, "G002").filter((k) => k === "seat_confirmed").length).toBe(1);
    await expect(page.locator('svg.map [data-guest="G002"]')).toHaveCount(1);
  });

  test("when reminder 2 would land on the close it is not sent; the progress strip says so", async ({ page, request }) => {
    const s = await closed(request, SCHED.short);
    expect(kindsOf(s, SCHED.short, "G001").filter((k) => k.startsWith("reminder"))).toEqual(["reminder_1"]);
    expect(eventOf(s, SCHED.short)!.event.warnings.join(" ")).toContain("only one reminder will go out");
    await openEvent(page, SCHED.short);
    await expect(page.getByRole("list", { name: "Progress" }).getByRole("listitem").filter({ hasText: "Reminder 2" })).toContainText("Would land after the close: not sent");
    await openSection(page, "Final headcount");
    await expect(page.locator(".finalview pre.mono, pre.mono").first()).toContainText("G001 | NO_REPLY | 0");
  });

  test("VIP demand above capacity alerts the host once, straight away, and seats stop at capacity", async ({ page, request }) => {
    const s = await closed(request, SCHED.vipcap);
    const over = s.alerts.filter((a) => a.event_id === SCHED.vipcap && a.type === "vip_over_capacity");
    expect(over).toHaveLength(1);
    // Raised the moment VIP demand first passes capacity (the second VIP couple), not at the close.
    const m = over[0].title.match(/^VIPs exceed capacity \((\d+) seats wanted, 2 available\)$/);
    expect(m, over[0].title).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(2);
    expect(over[0].created_at).toBeLessThan(eventOf(s, SCHED.vipcap)!.event.close_at);
    expect(eventOf(s, SCHED.vipcap)!.seatsUsed).toBeLessThanOrEqual(2);
    await openThread(page, SCHED.vipcap, "Host inbox");
    await expect(page.locator(".msg .subj").filter({ hasText: `[${SCHED.vipcap}] Host decision needed: VIPs exceed capacity` })).toHaveCount(1);
  });

  test("still unclear after the one clarification counts as not attending", async ({ page, request }) => {
    const s = await closed(request, M);
    expect(kindsOf(s, M, "G007").filter((k) => k === "clarification")).toHaveLength(1);
    expect(eventOf(s, M)!.lines.find((l) => l.guest_id === "G007")).toMatchObject({ status: "NO_REPLY", seats: 0 });
    await openThread(page, M, "G007");
    await expect(page.locator(".msg .meta").filter({ hasText: "clarification" })).toHaveCount(1);
  });

  test("a guest who changed yes to no is declined, gets no reminders and no seat mail", async ({ request }) => {
    const s = await closed(request, M);
    expect(eventOf(s, M)!.lines.find((l) => l.guest_id === "G008")).toMatchObject({ status: "DECLINED", seats: 0 });
    expect(kindsOf(s, M, "G008").filter((k) => /^reminder|seat_confirmed|waitlist_notice/.test(k))).toEqual([]);
  });

  test("after the full run every outbound subject starts with the event id and goes only to a guest or the host", async ({ page, request }) => {
    const s = await closed(request, M);
    const allowed = new Set([hostAddress(M), ...Array.from({ length: 8 }, (_, i) => guestAddress(M, i + 1))]); // exactly the sheet's addresses
    const out = msgsOf(s, M).filter((m) => m.direction === "out");
    expect(out.length).toBeGreaterThan(15);
    for (const m of out) {
      expect(m.subject.startsWith(`[${M}]`), m.subject).toBe(true);
      expect(allowed.has(m.to_addr ?? ""), `${m.kind} to ${m.to_addr}`).toBe(true);
    }
    await openThread(page, M, "Host inbox");
    await expect(page.locator('nav[aria-label="Threads"] button')).toHaveCount(9); // 8 guests + host: no caterer thread
  });

  test("ticks keep coming after the close, yet nothing is sent twice", async ({ request }) => {
    const s0 = await closed(request, M);
    const since = s0.scheduler!.lastAt;
    await expect.poll(async () => (await getState(request)).scheduler!.lastAt, { timeout: 75_000, intervals: [5_000] }).toBeGreaterThan(since);
    const s = await getState(request);
    const host = msgsOf(s, M, null);
    expect(host.filter((m) => m.kind === "final_headcount")).toHaveLength(1);
    expect(host.filter((m) => m.subject.includes("ESCALATION [G001]"))).toHaveLength(1);
    for (const g of ["G003", "G006"]) expect(kindsOf(s, M, g).filter((k) => k === "seat_confirmed"), g).toHaveLength(1);
    expect(kindsOf(s, M, "G004").filter((k) => k === "waitlist_notice")).toHaveLength(1);
  });

  test("every email this run produced went exactly where the mode says: the sheet's address (live), the redirect inbox (mock), or nowhere (stored)", async ({ request }) => {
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
});

// The MAIL event's close, through Gmail. Its guests answered by email (see email.spec.ts).
test.describe("scheduled email through Gmail", () => {
  test.skip(() => !sendsMail() || !gmailAvailable(), "the deployment stores mail, or no Gmail credentials for the tests");
  test.beforeEach(() => test.setTimeout(9 * MIN));
  const E = SCHED.mail;

  test("at the close the host's Final headcount arrives by Gmail with the exact lines, total and dietary count", async ({ request }) => {
    await closed(request, E);
    await outboxDrained(request, E);
    const s = await getState(request);
    const finals = outOf(s, E, null, "final_headcount");
    expect(finals).toHaveLength(1);
    expect(finals[0].to_addr).toBe(hostAddress(E));
    const g = await expectSentViaGmail(finals[0], E);
    for (const line of ["G001 | ATTENDING | 2", "G002 | DECLINED | 0", "G003 | NO_REPLY | 0", "G004 | NO_REPLY | 0", "G005 | ATTENDING | 1", "Total headcount (including plus-ones): 3"]) expect(g.body).toContain(line);
    expect(g.body.toLowerCase()).toContain("vegan: 1");
  });

  test("the silent VIP's ESCALATION and the seat confirmations arrive by Gmail; nobody else gets seat mail", async ({ request }) => {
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

  test("Gmail holds exactly the emails the app recorded: none missing, none sent twice", async ({ request }) => {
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
