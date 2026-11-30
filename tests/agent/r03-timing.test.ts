import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, outbox, roster, eventRow, reply, advance, advanceStepwise, START,
} from "../support/agentHarness";

// Case: "Guests who don't reply get a reminder after the gap given for the event, and no more
// than two reminders in all." / "When the window closes, which the owner expects within two
// hours of the upload ..."

const reminders = async (guestId: string) =>
  (await outbox("EV-01")).filter((m) => m.guest_id === guestId && m.kind.startsWith("reminder"));
const minutesAfterStart = (ms: number) => Math.round((ms - START.getTime()) / 60_000);

describe("R03 reminders and window timing", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R03] a silent guest gets reminder 1 after one gap and reminder 2 after two gaps, never a third", async () => {
    await upload({ guests: roster(1), event: eventRow({ gap: 5, window: 30 }) });
    await advanceStepwise(4);
    expect(await reminders("G001")).toHaveLength(0);
    await advanceStepwise(1);
    expect((await reminders("G001")).map((m) => m.kind)).toEqual(["reminder_1"]);
    await advanceStepwise(5);
    const r = await reminders("G001");
    expect(r.map((m) => m.kind)).toEqual(["reminder_1", "reminder_2"]);
    expect(r.map((m) => minutesAfterStart(m.created_at))).toEqual([5, 10]);
    await advanceStepwise(19); // up to minute 29, still open
    expect(await reminders("G001")).toHaveLength(2);
  });

  it("[R03] no reminder is sent at or after the window closes", async () => {
    await upload({ guests: roster(1), event: eventRow({ gap: 20, window: 30 }) });
    await advanceStepwise(35);
    const r = await reminders("G001");
    expect(r.map((m) => m.kind)).toEqual(["reminder_1"]);
    expect(minutesAfterStart(r[0].created_at)).toBe(20);
  });

  it("[R03] a guest who replied gets no reminder", async () => {
    await upload({ guests: roster(2), event: eventRow({ gap: 5, window: 30 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    await advanceStepwise(20);
    expect(await reminders("G001")).toHaveLength(0);
    expect(await reminders("G002")).toHaveLength(2);
  });

  it("[R03] an RSVP window longer than two hours is rejected or warned about", async () => {
    const up = await upload({ guests: roster(2), event: eventRow({ gap: 30, window: 180 }) });
    const said = [...up.errors, ...up.warnings].join("\n");
    expect(said).toMatch(/two hours|2 hours|120/i);
  });

  it("[R03] a window of exactly two hours is still accepted", async () => {
    const up = await upload({ guests: roster(2), event: eventRow({ gap: 30, window: 120 }) });
    expect(up.errors).toEqual([]);
    expect(up.ok).toBe(true);
  });
});
