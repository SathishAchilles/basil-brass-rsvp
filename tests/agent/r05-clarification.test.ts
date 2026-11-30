import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, mailOfKind, roster, eventRow, reply, advanceStepwise, finalBody, parseLines, parseTotal,
} from "../support/agentHarness";

// Case: "A reply that says "maybe" or is otherwise unclear gets one clarifying email, and if it is
// still unclear after that, the guest is counted as not attending."

const clarifications = async (g: string) => (await mailOfKind("EV-01", "clarification")).filter((m) => m.guest_id === g);

describe("R05 one clarification", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R05] a maybe gets exactly one clarifying email, even after a second unclear reply", async () => {
    await upload({ guests: roster(2), event: eventRow() });
    await reply("EV-01", "G001", "Maybe, depends on work.");
    expect(await clarifications("G001")).toHaveLength(1);
    await reply("EV-01", "G001", "Not sure yet, let me check.");
    await reply("EV-01", "G001", "Hmm, what's the dress code?");
    expect(await clarifications("G001")).toHaveLength(1);
  });

  it("[R05] an otherwise unclear reply also gets one clarifying email", async () => {
    await upload({ guests: roster(2), event: eventRow() });
    await reply("EV-01", "G002", "Hmm, what's the dress code?");
    expect(await clarifications("G002")).toHaveLength(1);
  });

  it("[R05] still unclear at close counts as not attending (NO_REPLY or DECLINED, 0 seats)", async () => {
    await upload({ guests: roster(2), event: eventRow() });
    await reply("EV-01", "G001", "Maybe, depends on work.");
    await reply("EV-01", "G001", "Not sure yet, let me check.");
    await reply("EV-01", "G002", "Yes, just me.");
    await advanceStepwise(31);
    const body = (await finalBody("EV-01"))!;
    const lines = parseLines(body);
    expect(["NO_REPLY", "DECLINED"]).toContain(lines.G001.status);
    expect(lines.G001.seats).toBe(0);
    expect(parseTotal(body)).toBe(1);
  });

  it("[R05] a clear yes after the clarification is counted", async () => {
    await upload({ guests: roster(2), event: eventRow() });
    await reply("EV-01", "G001", "Maybe, depends on work.");
    await reply("EV-01", "G001", "Yes, just me.");
    await advanceStepwise(31);
    expect(parseLines((await finalBody("EV-01"))!).G001).toEqual({ status: "ATTENDING", seats: 1 });
  });
});
