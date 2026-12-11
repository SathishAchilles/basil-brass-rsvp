import { test, expect } from "@playwright/test";
import { openEvent, openThread } from "../e2e/helpers";
import { arrivedMessageId, emailReply, eventOf, expectSentViaGmail, getState, gmailAvailable, guestAddress, hostAddress, msgsOf, outboxDrained, outOf, SCHED, sendsMail, type Msg } from "./prod";

// The email channel end to end, through the real Gmail account the deployment sends from.
// Runs when the deployment sends mail (MAIL_MODE gmail-live: to the addresses in the sheet, or
// gmail-mock: to one redirect inbox; set by global setup) and the Gmail credentials are available
// to the tests. Sheet addresses are plus-addresses of that Gmail account, so every email the app
// sends can be read here, and guests reply From their own sheet address. The MAIL event (gap 1, window 4)
// was started in global setup, and its guests' first answers were emailed into the app's inbox:
//   G001 yes + sister (vegan) · G002 no · G003 out-of-office auto-reply · G005 maybe · G004 VIP silent
test.describe.configure({ mode: "serial" });
const EV = SCHED.mail;
const MIN = 60_000;
const POLL = { timeout: 4 * MIN, intervals: [5_000] };

test.skip(() => !sendsMail(), "the deployment stores mail instead of sending it (no mail driver)");
test.skip(() => !gmailAvailable(), "no Gmail credentials for the tests (GOOGLE_* in env or .env.local)");
test.skip(() => process.env.SKIP_SCHEDULED === "1", "quick run: the MAIL event is not started");

const guestAddr = (g: string) => guestAddress(EV, g);
const out = (s: Awaited<ReturnType<typeof getState>>, g: string | null, kind: string) => outOf(s, EV, g, kind);
const expectDelivered = (m: Msg) => expectSentViaGmail(m, EV);
const inbound = async (request: import("@playwright/test").APIRequestContext, g: string, n = 1) => {
  // A reply is stored as it arrives and Gemini's reading is added a few seconds later: wait for both.
  await expect.poll(async () => msgsOf(await getState(request), EV, g).filter((m) => m.direction === "in" && m.reading).length, { ...POLL, message: `${g}: reply read from the inbox` }).toBeGreaterThanOrEqual(n);
  return msgsOf(await getState(request), EV, g).filter((m) => m.direction === "in");
};

test.describe("email through Gmail", () => {
  test("[R02][R10][R11] every invitation went out through Gmail to the address in the sheet (or, in redirect mode, the redirect inbox)", async ({ request }) => {
    await outboxDrained(request, EV);
    const s = await getState(request);
    const inv = msgsOf(s, EV).filter((m) => m.kind === "invitation");
    expect(inv.map((m) => m.guest_id).sort()).toEqual(["G001", "G002", "G003", "G004", "G005"]);
    let vip = "";
    for (const m of inv) {
      expect(m.to_addr, "addressed as in the sheet").toBe(guestAddr(m.guest_id!));
      const g = await expectDelivered(m);
      if (m.guest_id === "G004") vip = g.headers.subject;
    }
    expect(vip).toBe(`[${EV}] A personal invitation to Inbox Dinner`);
  });

  test("[R06] a yes sent by email is read from the inbox, understood, acknowledged in the same thread and seated", async ({ page, request }) => {
    const [r] = await inbound(request, "G001");
    expect(r.body).toBe("Yes, I'll come with my sister. She is vegan."); // quoted history stripped
    expect(r.reading?.status).toBe("yes");
    expect(r.reading?.plus_ones).toBe(1);
    expect(r.reading?.source).not.toBe("fallback");
    await expect.poll(async () => out(await getState(request), "G001", "reply_received")[0]?.delivery, POLL).toBe("sent");
    const s = await getState(request);
    const ack = await expectDelivered(out(s, "G001", "reply_received")[0]);
    expect(ack.headers["in-reply-to"], "threaded onto the invitation").toBe(await arrivedMessageId(out(s, "G001", "invitation")[0]));
    await openThread(page, EV, "G001");
    await expect(page.locator(".msg.in").filter({ hasText: "She is vegan." })).toContainText("Gemini’s reading");
    await expect(page.locator(".msg.out .pill").first()).toHaveText("sent");
    await openEvent(page, EV);
    await expect(page.locator('svg.map [data-guest="G001"]')).toHaveCount(2);
  });

  test("[R04] a no sent by email declines the guest, and that guest gets nothing more, not even a reminder", async ({ request }) => {
    const [r] = await inbound(request, "G002");
    expect(r.reading?.status).toBe("no");
    // Reminder 1 went to the silent guests: by then G002's decline had been read.
    await expect.poll(async () => out(await getState(request), "G003", "reminder_1").length, POLL).toBe(1);
    const s = await getState(request);
    expect(msgsOf(s, EV, "G002").filter((m) => m.direction === "out").map((m) => m.kind)).toEqual(["invitation"]);
    expect(eventOf(s, EV)!.guests.find((g) => g.guest_id === "G002")!.status).toBe("DECLINED");
  });

  test("[R03][R12] an out-of-office auto-reply is ignored: the guest stays silent and is reminded in the same thread", async ({ request }) => {
    await expect.poll(async () => out(await getState(request), "G003", "reminder_1")[0]?.delivery, POLL).toBe("sent");
    const s = await getState(request);
    expect(msgsOf(s, EV, "G003").filter((m) => m.direction === "in"), "auto-reply not recorded as an answer").toEqual([]);
    expect(eventOf(s, EV)!.guests.find((g) => g.guest_id === "G003")!.status).toBe("NO REPLY YET");
    const r1 = await expectDelivered(out(s, "G003", "reminder_1")[0]);
    expect(r1.headers["in-reply-to"]).toBe(await arrivedMessageId(out(s, "G003", "invitation")[0]));
  });

  test("[R05] a maybe by email gets one clarification email; answering that email seats the guest", async ({ page, request }) => {
    const [first] = await inbound(request, "G005");
    expect(["maybe", "unclear"]).toContain(first.reading?.status);
    await expect.poll(async () => out(await getState(request), "G005", "clarification")[0]?.delivery, POLL).toBe("sent");
    let s = await getState(request);
    const clar = out(s, "G005", "clarification")[0];
    const g = await expectDelivered(clar);
    // Threaded onto the guest's latest email before it (here the "We've got your response" ack).
    const before = msgsOf(s, EV, "G005").filter((m) => m.direction === "out" && m.id < clar.id).at(-1)!;
    expect(g.headers["in-reply-to"]).toBe(await arrivedMessageId(before));
    await emailReply(clar, "Yes, just me. See you there!");
    await inbound(request, "G005", 2);
    s = await getState(request);
    expect(out(s, "G005", "clarification")).toHaveLength(1); // never a second one
    expect(msgsOf(s, EV, "G005").filter((m) => m.direction === "in").at(-1)!.reading?.status).toBe("yes");
    await openEvent(page, EV);
    await expect(page.locator('svg.map [data-guest="G005"]')).toHaveCount(1);
  });

  test("[R08] the silent VIP's heads-up reaches the host's inbox through Gmail", async ({ request }) => {
    await expect.poll(async () => msgsOf(await getState(request), EV, null).find((m) => m.subject.includes("VIP heads-up"))?.delivery, POLL).toBe("sent");
    const m = msgsOf(await getState(request), EV, null).find((x) => x.subject.includes("VIP heads-up"))!;
    expect(m.to_addr).toBe(hostAddress(EV));
    await expectDelivered(m);
  });
});

