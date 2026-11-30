import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { beforeEachAgent, afterEachAgent, upload, mailOfKind, roster, eventRow, emailOf, advance } from "../support/agentHarness";

// Case: "Every guest is emailed once at the start and asked whether they are coming,
// whether they are bringing anyone and whether they have any dietary requirements."

describe("R02 invitation", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R02] every guest gets exactly one invitation, at upload, to their own address", async () => {
    await upload({ guests: roster(6, [2]), event: eventRow() });
    const inv = await mailOfKind("EV-01", "invitation");
    expect(inv.map((m) => m.guest_id).sort()).toEqual(["G001", "G002", "G003", "G004", "G005", "G006"]);
    for (const m of inv) expect(m.to_addr).toBe(emailOf(m.guest_id!));
    await advance(29);
    expect(await mailOfKind("EV-01", "invitation")).toHaveLength(6);
  });

  it("[R02] the invitation asks about attending, bringing anyone and dietary requirements", async () => {
    await upload({ guests: roster(2, [1]), event: eventRow() });
    for (const m of await mailOfKind("EV-01", "invitation")) {
      expect(m.body).toMatch(/coming|attend/i);
      expect(m.body).toMatch(/bring/i);
      expect(m.body).toMatch(/dietary/i);
    }
  });
});
