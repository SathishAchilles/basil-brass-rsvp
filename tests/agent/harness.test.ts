import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { beforeEachAgent, afterEachAgent, upload, mailOfKind } from "../support/agentHarness";
import { GOOD_GUESTS, GOOD_EVENT } from "../helpers";

describe("agent harness", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);
  it("uploads a good file and queues one invitation per guest", async () => {
    const up = await upload({ guests: GOOD_GUESTS, event: GOOD_EVENT });
    expect(up.ok).toBe(true);
    expect(await mailOfKind("EV-01", "invitation")).toHaveLength(3);
  });
});
