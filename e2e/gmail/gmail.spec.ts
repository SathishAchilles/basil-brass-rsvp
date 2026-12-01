import { test, expect, type APIRequestContext } from "@playwright/test";
import { advance, openHeadcount, openThread, seedEvent, threadKinds } from "../helpers";

// The whole email chain through Gmail (a local fake: the app never sees real credentials here).
// The app sends with MAIL_DRIVER=gmail; guests "answer in Gmail" through the fake's control route,
// and every check is on what the host sees in the dashboard.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3318";
const ME = "host.account@gmail.test"; // the fake's signed-in account: every email is redirected here
const email = (n: number) => `g${n}.ev-gm@example.com`;
const gmailReply = async (request: APIRequestContext, n: number, text: string, o: { ageMs?: number; headers?: Record<string, string> } = {}) => {
  const r = await request.post(`${FAKE}/__reply`, { data: { guestEmail: email(n), text, ...o } });
  expect(r.ok(), await r.text()).toBe(true);
};
const tick = async (request: APIRequestContext) => expect((await request.post("/api/tick")).ok()).toBe(true);

test.describe("email chain through Gmail", () => {
  test.beforeAll(async ({ request }) => {
    await request.post(`${FAKE}/__reset`);
    await seedEvent(request, { id: "EV-GM", name: "Gmail Dinner", capacity: 4, guests: 6, vips: [1], gap: 5, window: 30 });
    await tick(request); // sends the queued invitations
  });

  test("[R02][R10] every invitation goes out through Gmail, redirected to the signed-in account, and shows as sent", async ({ page, request }) => {
    const sent = (await (await request.get(`${FAKE}/__sent`)).json()) as { to: string; subject: string; text: string }[];
    const invites = sent.filter((s) => s.subject.startsWith("[EV-GM] ") && /invit/i.test(s.subject));
    expect(invites).toHaveLength(6);
    expect(invites.every((s) => s.to === ME)).toBe(true);
    for (let n = 1; n <= 6; n++) expect(invites.some((s) => s.text.includes(`Intended recipient: ${email(n)}`))).toBe(true);
    await openThread(page, "EV-GM", "G002");
    const pill = page.locator(".msg.out .pill").first();
    await expect(pill).toHaveText("sent");
    await expect(pill).toHaveAttribute("title", `delivered to ${ME} (mock) via Gmail`);
  });

  test("a guest's Gmail reply is matched to them although Gmail rewrote the Message-ID, read once, and acknowledged", async ({ page, request }) => {
    await gmailReply(request, 2, "Yes, coming with my wife.");
    await tick(request);
    await tick(request); // polling again must not count it twice
    await openThread(page, "EV-GM", "G002");
    expect(await threadKinds(page)).toEqual(["invitation", "reply", "reply received"]);
    await expect(page.locator(".msg.in .body")).toHaveText("Yes, coming with my wife.");
    await openHeadcount(page, "EV-GM");
    await expect(page.locator('svg.map [data-guest="G002"]')).toHaveCount(2);
  });

  test("[R04] a decline that is already in the inbox stops that guest's due reminder", async ({ page, request }) => {
    await gmailReply(request, 3, "Can't make it, sorry.");
    await advance(request, "EV-GM", 6); // reminder 1 is due for everyone silent
    await openThread(page, "EV-GM", "G003");
    expect(await threadKinds(page)).toEqual(["invitation", "reply"]);
    await openThread(page, "EV-GM", "G004");
    expect(await threadKinds(page)).toEqual(["invitation", "reminder 1"]); // reminders did run
  });

  test("a reply that hits a temporary Gmail error is retried on the next check and counted once", async ({ page, request }) => {
    await request.post(`${FAKE}/__fail`, { data: { gets: 1 } });
    await gmailReply(request, 4, "Yes, just me.");
    await tick(request); // the read fails
    await openThread(page, "EV-GM", "G004");
    await expect(page.locator(".msg.in")).toHaveCount(0);
    await tick(request); // retried
    await openThread(page, "EV-GM", "G004");
    await expect(page.locator(".msg.in")).toHaveCount(1);
  });

  test("an out-of-office reply is ignored", async ({ page, request }) => {
    await gmailReply(request, 5, "I am out of office until Monday.", { headers: { "auto-submitted": "auto-replied" } });
    await tick(request);
    await openThread(page, "EV-GM", "G005");
    await expect(page.locator(".msg.in")).toHaveCount(0);
  });

  test("[R09] a reply that reached Gmail before the deadline counts, even when it is read after the close", async ({ page, request }) => {
    await advance(request, "EV-GM", 23); // 29 minutes in: one minute left
    await gmailReply(request, 6, "Yes, just me.", { ageMs: 3 * 60_000 }); // arrived three minutes ago, before the close
    await advance(request, "EV-GM", 2); // the close runs; the reply is read in the same tick
    await openThread(page, "EV-GM", "Host inbox");
    const final = page.locator(".msg").filter({ has: page.locator(".subj", { hasText: "[EV-GM] Final headcount" }) });
    await expect(final).toHaveCount(1);
    await expect(final.locator(".body")).toContainText("G006 | ATTENDING | 1");
    await expect(page.locator(".msg .subj").filter({ hasText: "late reply" })).toHaveCount(0);
  });
});
