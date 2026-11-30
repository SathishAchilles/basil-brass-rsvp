import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, roster, eventRow, reply, advanceStepwise, finalBody, parseLines, mailOfKind,
} from "../support/agentHarness";

// Case: "If more people want to come than there are seats, VIPs get their seats first, then the
// others in the order they replied, and everyone who doesn't fit is told clearly that they are
// on the waitlist."

const later = () => vi.setSystemTime(Date.now() + 60_000);

describe("R07 VIPs first, then reply order, waitlist told", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R07] a VIP who replies last is seated ahead of earlier non-VIPs", async () => {
    await upload({ guests: roster(4, [4]), event: eventRow({ capacity: 3, window: 30 }) });
    await reply("EV-01", "G001", "Yes, just me."); later();
    await reply("EV-01", "G002", "Yes, just me."); later();
    await reply("EV-01", "G003", "Yes, just me."); later();
    await reply("EV-01", "G004", "Yes, just me.");
    await advanceStepwise(31);
    const l = parseLines((await finalBody("EV-01"))!);
    expect(l.G004.status).toBe("ATTENDING");
    expect([l.G001.status, l.G002.status, l.G003.status]).toEqual(["ATTENDING", "ATTENDING", "WAITLISTED"]);
  });

  it("[R07] non-VIPs are seated in the order they replied, not roster order", async () => {
    await upload({ guests: roster(4), event: eventRow({ capacity: 2 }) });
    await reply("EV-01", "G004", "Yes, just me."); later();
    await reply("EV-01", "G002", "Yes, just me."); later();
    await reply("EV-01", "G001", "Yes, just me."); later();
    await reply("EV-01", "G003", "Yes, just me.");
    await advanceStepwise(31);
    const l = parseLines((await finalBody("EV-01"))!);
    expect(l.G004.status).toBe("ATTENDING");
    expect(l.G002.status).toBe("ATTENDING");
    expect(l.G001.status).toBe("WAITLISTED");
    expect(l.G003.status).toBe("WAITLISTED");
  });

  it("[R07] everyone who does not fit is told clearly they are on the waitlist; seated guests are confirmed", async () => {
    await upload({ guests: roster(4), event: eventRow({ capacity: 4 }) });
    await reply("EV-01", "G001", "Yes, bringing 2 friends."); later();
    await reply("EV-01", "G002", "Yes, coming with my wife."); later();
    await reply("EV-01", "G003", "Yes, just me."); later();
    await reply("EV-01", "G004", "Yes, bringing 3 colleagues.");
    await advanceStepwise(31);
    const l = parseLines((await finalBody("EV-01"))!);
    const waitlisted = Object.keys(l).filter((k) => l[k].status === "WAITLISTED").sort();
    const seated = Object.keys(l).filter((k) => l[k].status === "ATTENDING").sort();
    expect(waitlisted.length).toBeGreaterThan(0);
    const notices = await mailOfKind("EV-01", "waitlist_notice");
    expect(notices.map((m) => m.guest_id).sort()).toEqual(waitlisted);
    for (const m of notices) expect(m.body).toMatch(/waitlist/i);
    const confirms = await mailOfKind("EV-01", "seat_confirmed");
    expect(confirms.map((m) => m.guest_id).sort()).toEqual(seated);
  });

  it("[R07] waitlist notices and seat confirmations go out only after the window closes", async () => {
    await upload({ guests: roster(3), event: eventRow({ capacity: 1 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    await reply("EV-01", "G002", "Yes, just me.");
    await advanceStepwise(29);
    expect(await mailOfKind("EV-01", "waitlist_notice")).toHaveLength(0);
    await advanceStepwise(2);
    expect((await mailOfKind("EV-01", "waitlist_notice")).map((m) => m.guest_id)).toEqual(["G002"]);
  });
});
