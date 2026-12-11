import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { beforeEachAgent, afterEachAgent, upload, roster, eventRow, guestsOf, outbox, emailOf, tick, finalBody, parseLines, alertsOf } from "../support/agentHarness";
import { installFakeGemini } from "../support/fakeFetch";
import { FakeGmail, ME, useFakeGmailEnv, clearGmailEnv } from "../support/fakeGmail";
import { flushOutbox } from "@/lib/email";
import { pollInbox, resetInboxPollForTests } from "@/lib/agent";
import { buildRaw, resetGmailForTests, stripQuoted } from "@/lib/gmail";
import { q, type MessageRow } from "@/lib/db";

let gmail: FakeGmail;

async function start(n = 2, o: { live?: boolean } = {}) {
  useFakeGmailEnv(o);
  await upload({ guests: roster(n), event: eventRow({ gap: 5, window: 30, capacity: 10 }) });
  await flushOutbox(20_000);
}
const seen = () => q<{ ext_id: string; outcome: string; guest_id: string | null }>(`SELECT * FROM inbound_seen ORDER BY seen_at, ext_id`);
const inbound = (guestId: string) => q<MessageRow>(`SELECT * FROM messages WHERE event_id='EV-01' AND guest_id=$1 AND direction='in'`, [guestId]);

describe("Gmail driver", () => {
  beforeEach(async () => {
    await beforeEachAgent();
    gmail = new FakeGmail();
    installFakeGemini(gmail.handler);
    resetGmailForTests();
    resetInboxPollForTests();
  });
  afterEach(() => {
    clearGmailEnv();
    afterEachAgent();
  });

  it("is off unless MAIL_DRIVER=gmail, even with Google credentials present: nothing leaves the app", async () => {
    useFakeGmailEnv();
    delete process.env.MAIL_DRIVER;
    await upload({ guests: roster(2), event: eventRow() });
    await flushOutbox(5_000);
    expect(gmail.sent).toHaveLength(0);
    expect(gmail.tokenCalls).toBe(0);
    expect((await outbox("EV-01")).every((m) => m.delivery === "not_delivered")).toBe(true);
    expect((await pollInbox()).checked).toBe(0);
  });

  it("by default redirects every email to the signed-in Gmail account, naming the intended recipient", async () => {
    await start(2);
    expect(gmail.sent).toHaveLength(2);
    expect(gmail.sent.every((s) => s.to === ME)).toBe(true);
    expect(gmail.sent[0].text).toContain(`Intended recipient: ${emailOf("G001")}`);
    expect(gmail.sent[0].subject).toBe("[EV-01] You're invited: Launch Dinner");
    const out = await outbox("EV-01");
    expect(out.map((m) => m.delivery)).toEqual(["sent", "sent"]);
    expect(out[0].to_addr).toBe(emailOf("G001")); // the thread still records who it was for
    expect(out[0].delivery_note).toBe(`delivered to ${ME} (mock) via Gmail`);
    // Gmail's own Message-ID is stored, not the one we proposed, so replies can be matched.
    expect(out[0].rfc_id).toMatch(/^<CA[0-9a-f]+@mail\.gmail\.test>$/);
    expect(out[0].ext_thread_id).toBeTruthy();
    expect(gmail.tokenCalls).toBe(1); // the access token is cached across sends
  });

  it("MAIL_LIVE=1 sends to each guest's own address, without the mock header", async () => {
    await start(2, { live: true });
    expect(gmail.sent.map((s) => s.to)).toEqual([emailOf("G001"), emailOf("G002")]);
    expect(gmail.sent[0].text).not.toContain("MOCK MODE");
  });

  it("threads a reminder onto the guest's invitation (In-Reply-To = the invitation's stored Message-ID)", async () => {
    await start(1, { live: true });
    const invite = (await outbox("EV-01"))[0];
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await tick({ flush: false });
    await flushOutbox(5_000);
    const reminder = gmail.sent[1];
    expect(reminder.subject).toMatch(/Reminder/);
    expect(reminder.headers["in-reply-to"]).toBe(invite.rfc_id);
    expect(reminder.headers["references"]).toBe(invite.rfc_id);
  });

  it("reads a guest's emailed reply once: polling again never counts it twice", async () => {
    await start(2);
    const [toG1] = gmail.sentFor("G001");
    gmail.reply({ to: toG1, from: `Aarav <${ME}>`, text: "Yes, coming with my wife.\n\nOn Tue, 1 Dec 2026 at 15:30, Basil & Brass <x@y> wrote:\n> [MOCK MODE] Intended recipient: g001@example.com\n> You're invited" });
    const first = await pollInbox();
    const again = await pollInbox();
    expect(first).toEqual({ checked: 1, processed: 1 });
    expect(again).toEqual({ checked: 0, processed: 0 });
    const msgs = await inbound("G001");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body).toBe("Yes, coming with my wife."); // quoted history removed
    const g1 = (await guestsOf("EV-01"))[0];
    expect(g1.replied).toBe(true);
    expect(g1.answer).toBe("yes");
    expect(g1.plus_ones).toBe(1);
    expect(await inbound("G002")).toHaveLength(0);
    // The agent's own sent mail in the inbox (mock mode sends to itself) is never treated as a reply.
    expect((await seen()).map((s) => s.outcome)).toEqual(["processed"]);
  });

  it("tick() picks up replies before it checks the RSVP window", async () => {
    await start(1);
    gmail.reply({ to: gmail.sentFor("G001")[0], from: ME, text: "Can't make it, sorry." });
    const r = await tick({ flush: false });
    expect(r.inbox).toEqual({ checked: 1, processed: 1 });
    expect((await guestsOf("EV-01"))[0].answer).toBe("no");
  });

  it("when Gmail files several guests into one thread, In-Reply-To decides whose reply it is", async () => {
    gmail.oneThread = true;
    await start(3);
    gmail.reply({ to: gmail.sentFor("G002")[0], from: ME, text: "Yes, just me." });
    await pollInbox();
    expect((await inbound("G002"))).toHaveLength(1);
    expect((await inbound("G001"))).toHaveLength(0);
    expect((await inbound("G003"))).toHaveLength(0);
  });

  it("a shared thread with no In-Reply-To is not guessed at", async () => {
    gmail.oneThread = true;
    await start(2);
    gmail.reply({ to: gmail.sentFor("G001")[0], from: ME, text: "Yes, just me.", inReplyTo: null });
    await pollInbox();
    expect(await inbound("G001")).toHaveLength(0);
    expect((await seen())[0].outcome).toMatch(/several guests/);
  });

  it("in live mode only the guest's own address counts; out-of-office replies are ignored", async () => {
    await start(2, { live: true });
    gmail.reply({ to: gmail.sentTo(emailOf("G001"))[0], from: "someone.else@example.com", text: "Yes, just me." });
    gmail.reply({ to: gmail.sentTo(emailOf("G002"))[0], from: `G2 <${emailOf("G002")}>`, text: "I am out of office until Monday.", extraHeaders: { "auto-submitted": "auto-replied" } });
    await pollInbox();
    expect(await inbound("G001")).toHaveLength(0);
    expect(await inbound("G002")).toHaveLength(0);
    expect((await seen()).map((s) => s.outcome).sort()).toEqual(["ignored: automatic reply", "ignored: sent by someone.else@example.com, not the guest"]);
    gmail.reply({ to: gmail.sentTo(emailOf("G001"))[0], from: `Guest A <${emailOf("G001").toUpperCase()}>`, text: "Yes, bringing 2 friends." });
    await pollInbox();
    expect((await guestsOf("EV-01"))[0].plus_ones).toBe(2);
  });

  it("an HTML-only reply is read as text", async () => {
    await start(1);
    gmail.reply({ to: gmail.sentFor("G001")[0], from: ME, text: "", html: "<div>Yes, just me.</div><blockquote>old mail</blockquote>" });
    await pollInbox();
    expect((await inbound("G001"))[0]?.body).toBe("Yes, just me.");
  });

  it("a reply already in the inbox stops a due reminder, even when the regular inbox check is not due yet", async () => {
    await start(1, { live: true });
    process.env.GMAIL_POLL_SECONDS = "600"; // the regular check runs at most every 10 minutes
    await tick({ flush: false }); // regular check runs now and finds nothing
    vi.setSystemTime(Date.now() + 4 * 60_000);
    gmail.reply({ to: gmail.sentTo(emailOf("G001"))[0], from: emailOf("G001"), text: "Can't make it, sorry." });
    vi.setSystemTime(Date.now() + 2 * 60_000); // reminder due at 5 min; regular check not due until 10 min
    const r = await tick({ flush: false });
    expect(r.reminders).toBe(0);
    expect(r.inbox).toMatchObject({ checked: 1, processed: 1 });
    expect((await outbox("EV-01")).map((m) => m.kind)).not.toContain("reminder_1");
    expect((await guestsOf("EV-01"))[0].answer).toBe("no");
  });

  it("a reply that reached the inbox before the deadline counts as on time even if it is read after it", async () => {
    await start(2, { live: true });
    vi.setSystemTime(Date.now() + 29 * 60_000); // window is 30 minutes
    gmail.reply({ to: gmail.sentTo(emailOf("G001"))[0], from: emailOf("G001"), text: "Yes, coming with my wife." });
    gmail.reply({ to: gmail.sentTo(emailOf("G002"))[0], from: emailOf("G002"), text: "Hmm, what's the dress code?" });
    vi.setSystemTime(Date.now() + 2 * 60_000); // read at 31 minutes, after the close
    const r = await tick({ flush: false });
    expect(r.closed).toBe(1);
    const lines = parseLines((await finalBody("EV-01"))!);
    expect(lines.G001).toEqual({ status: "ATTENDING", seats: 2 });
    expect((await alertsOf("EV-01")).map((a) => a.type)).not.toContain("late_reply");
    // No "please reply by 10:30" clarification once 10:30 has passed.
    expect((await outbox("EV-01")).filter((m) => m.kind === "clarification")).toHaveLength(0);
    expect(lines.G002.status).toBe("NO_REPLY");
  });

  it("a reply that fails on a temporary Gmail error is retried on the next poll and counted once", async () => {
    await start(1);
    gmail.reply({ to: gmail.sentFor("G001")[0], from: ME, text: "Yes, just me." });
    gmail.failGets = 1;
    expect(await pollInbox()).toEqual({ checked: 1, processed: 0 });
    expect((await seen())[0].outcome).toBe("retry");
    expect(await pollInbox()).toEqual({ checked: 1, processed: 1 });
    expect(await pollInbox()).toEqual({ checked: 0, processed: 0 });
    expect(await inbound("G001")).toHaveLength(1);
    expect((await guestsOf("EV-01"))[0].answer).toBe("yes");
  });

  it("a reply that keeps failing is given up after three tries, not retried forever", async () => {
    await start(1);
    gmail.reply({ to: gmail.sentFor("G001")[0], from: ME, text: "Yes, just me." });
    gmail.failGets = 10;
    for (let i = 0; i < 5; i++) await pollInbox();
    expect(gmail.failGets).toBe(7); // three attempts used
    const [s] = await seen();
    expect(s.outcome).toMatch(/^error: Gmail 503/);
  });

  it("a Gmail outage does not stop tick(): reminders and closing still run", async () => {
    await start(1);
    gmail.failList = true;
    const r = await tick({ flush: false });
    expect(r.inbox).toMatchObject({ checked: 0, processed: 0 });
    expect((r.inbox as { error?: string }).error).toMatch(/Gmail 500/);
    expect(r.events).toBe(1);
  });

  it("a revoked refresh token marks mail failed with a readable reason", async () => {
    useFakeGmailEnv();
    process.env.GMAIL_REFRESH_TOKEN = "revoked";
    await upload({ guests: roster(1), event: eventRow() });
    await flushOutbox(5_000);
    const [m] = await outbox("EV-01");
    expect(m.delivery).toBe("failed");
    expect(m.delivery_note).toMatch(/Google sign-in failed: invalid_grant/);
  });
});

describe("Gmail message helpers", () => {
  it("encodes non-ASCII subjects and sender names, and wraps the base64 body", () => {
    const raw = buildRaw({ to: "a@b.c", subject: "[EV-01] Invité — dîner", text: "é".repeat(100), fromName: "Basil & Brass", messageId: "<x@y>" }, "me@gmail.com");
    const decoded = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    expect(decoded).toContain("Subject: =?UTF-8?B?");
    expect(decoded).toContain("From: Basil & Brass <me@gmail.com>");
    expect(decoded).toContain("Message-ID: <x@y>");
    expect(decoded.split("\r\n\r\n")[1].split("\r\n").every((l) => l.length <= 76)).toBe(true);
  });

  it("strips quoted history from common mail clients", () => {
    expect(stripQuoted("Yes, just me.\n\nOn Mon, 30 Nov 2026 at 10:00, Basil <a@b>\nwrote:\n> invite")).toBe("Yes, just me.");
    expect(stripQuoted("No thanks.\r\n-----Original Message-----\r\nFrom: x")).toBe("No thanks.");
    expect(stripQuoted("Coming!\n________________________________\nFrom: Basil\nSent: Monday")).toBe("Coming!");
    expect(stripQuoted("> quoted only")).toBe("");
  });
});

describe("Gmail outbox under concurrency", () => {
  beforeEach(async () => {
    await beforeEachAgent();
    gmail = new FakeGmail();
    installFakeGemini(gmail.handler);
    resetGmailForTests();
    resetInboxPollForTests();
  });
  afterEach(() => {
    clearGmailEnv();
    afterEachAgent();
  });

  it("two outbox flushes at once still send a guest's emails in order, each threaded onto the one before", async () => {
    await start(1);
    const { enqueue } = await import("@/lib/email");
    for (const kind of ["reply_received", "clarification", "reminder_1"]) {
      await enqueue({ event_id: "EV-01", guest_id: "G001", kind, to: emailOf("G001"), subject: `[EV-01] ${kind}`, body: kind });
    }
    gmail.sendDelayMs = 150; // each send is slow, so the two flushes overlap
    await Promise.all([flushOutbox(10_000), flushOutbox(10_000)]);
    const out = (await outbox("EV-01")).filter((m) => m.guest_id === "G001");
    expect(out.map((m) => m.delivery)).toEqual(["sent", "sent", "sent", "sent"]);
    // Gmail received them in order, and each one's In-Reply-To is the previous one's stored Message-ID.
    expect(gmail.sent.map((s) => s.subject)).toEqual([out[0].subject, "[EV-01] reply_received", "[EV-01] clarification", "[EV-01] reminder_1"]);
    for (let i = 1; i < out.length; i++) {
      expect(gmail.sent[i].headers["in-reply-to"], out[i].kind).toBe(out[i - 1].rfc_id);
    }
  });

  it("a Gmail quota or rate limit keeps the email queued, stops the round, and the next flush sends it", async () => {
    useFakeGmailEnv();
    await upload({ guests: roster(3), event: eventRow({ gap: 5, window: 30, capacity: 10 }) });
    gmail.failSends = [{ status: 403, message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'" }];
    const r1 = await flushOutbox(10_000);
    expect(gmail.sendAttempts, "stops after the limit instead of hammering").toBe(1);
    expect(r1.failed).toBe(0);
    let out = await outbox("EV-01");
    expect(out.map((m) => m.delivery)).toEqual(["queued", "queued", "queued"]);
    expect(out[0].delivery_note).toMatch(/^waiting to retry: .*Quota exceeded/);
    await flushOutbox(10_000);
    out = await outbox("EV-01");
    expect(out.map((m) => m.delivery)).toEqual(["sent", "sent", "sent"]);
    expect(gmail.sent).toHaveLength(3);
  });

  it("the daily sending limit and a 429 are temporary too; a malformed request is a real failure", async () => {
    const { isTemporaryLimit } = await import("@/lib/email");
    expect(isTemporaryLimit("Gmail 429: User-rate limit exceeded.  Retry after 2026-12-11T08:38:58Z (Mail sending)")).toBe(true);
    expect(isTemporaryLimit("Gmail 403: You have reached your daily email sending quota.")).toBe(true);
    expect(isTemporaryLimit("Gmail 503: Backend Error")).toBe(true);
    expect(isTemporaryLimit("Gmail 400: Invalid To header")).toBe(false);
    expect(isTemporaryLimit("Google sign-in failed: invalid_grant")).toBe(false);
  });
});

