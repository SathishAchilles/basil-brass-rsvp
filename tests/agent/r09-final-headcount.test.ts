import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, roster, eventRow, reply, advance, advanceStepwise, mailOfKind, closeEvent, HOST,
} from "../support/agentHarness";

// Case: "When the window closes ... the host gets one email with the subject Final headcount. It has
// one line per guest ... G001 | ATTENDING | 2 ... Below the guest lines there is a total headcount
// including plus-ones, and a count of each dietary requirement."

describe("R09 final headcount email", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R09] exactly one Final headcount email goes to the host, however often close and tick run", async () => {
    await upload({ guests: roster(3), event: eventRow() });
    await reply("EV-01", "G001", "Yes, just me.");
    await advanceStepwise(31);
    await closeEvent("EV-01");
    await advance(1);
    await closeEvent("EV-01");
    await advance(60);
    const finals = await mailOfKind("EV-01", "final_headcount");
    expect(finals).toHaveLength(1);
    expect(finals[0].to_addr).toBe(HOST);
    expect(finals[0].subject).toMatch(/Final headcount$/);
    expect(finals[0].subject).toBe("[EV-01] Final headcount");
  });

  it("[R09] the body has one exact line per guest, the total including plus-ones, and dietary counts", async () => {
    await upload({ guests: roster(5, [5]), event: eventRow({ capacity: 4 }) });
    await reply("EV-01", "G001", "Yes! Both of us are vegetarian, coming with my husband.");
    await reply("EV-01", "G002", "Can't make it, sorry.");
    await reply("EV-01", "G003", "Yes, just me, I'm vegan.");
    await advance(1);
    await reply("EV-01", "G004", "Yes, bringing 2 friends.");
    // G005 is a silent VIP.
    await advanceStepwise(31);
    const [final] = await mailOfKind("EV-01", "final_headcount");
    expect(final.body).toBe(
      [
        "G001 | ATTENDING | 2",
        "G002 | DECLINED | 0",
        "G003 | ATTENDING | 1",
        "G004 | WAITLISTED | 0",
        "G005 | NO_REPLY | 0",
        "",
        "Total headcount (including plus-ones): 3",
        "",
        "Dietary requirements:",
        "vegetarian: 2",
        "vegan: 1",
      ].join("\n"),
    );
  });

  it("[R09] the Final headcount is sent when the window closes, not before", async () => {
    await upload({ guests: roster(2), event: eventRow({ window: 30 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    await advanceStepwise(29);
    expect(await mailOfKind("EV-01", "final_headcount")).toHaveLength(0);
    await advanceStepwise(1);
    expect(await mailOfKind("EV-01", "final_headcount")).toHaveLength(1);
  });
});
