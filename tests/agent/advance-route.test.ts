import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { beforeEachAgent, afterEachAgent, upload, roster, eventRow, eventOf, mailOfKind, reply } from "../support/agentHarness";
import { POST } from "@/app/api/test/advance/route";

const call = (body: unknown) =>
  POST(new Request("http://test/api/test/advance", { method: "POST", body: JSON.stringify(body) }));

describe("test-only advance route", () => {
  beforeEach(beforeEachAgent);
  afterEach(() => {
    delete process.env.ENABLE_TEST_ROUTES;
    afterEachAgent();
  });

  it("answers 404 and changes nothing when ENABLE_TEST_ROUTES is not set", async () => {
    delete process.env.ENABLE_TEST_ROUTES;
    await upload({ guests: roster(2), event: eventRow({ gap: 5, window: 30 }) });
    const before = await eventOf("EV-01");
    const res = await call({ eventId: "EV-01", minutes: 5 });
    expect(res.status).toBe(404);
    const after = await eventOf("EV-01");
    expect(after.close_at).toBe(before.close_at);
    expect(after.started_at).toBe(before.started_at);
  });

  it("moves time forward by one gap: silent guests get a reminder, replied guests do not", async () => {
    process.env.ENABLE_TEST_ROUTES = "1";
    await upload({ guests: roster(2), event: eventRow({ gap: 5, window: 30 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    const res = await call({ eventId: "EV-01", minutes: 5 });
    expect(res.status).toBe(200);
    expect((await mailOfKind("EV-01", "reminder_1")).map((m) => m.guest_id)).toEqual(["G002"]);
  });

  it("moving past the window closes the event and queues the Final headcount", async () => {
    process.env.ENABLE_TEST_ROUTES = "1";
    await upload({ guests: roster(2), event: eventRow({ gap: 5, window: 10 }) });
    await call({ eventId: "EV-01", minutes: 11 });
    expect((await eventOf("EV-01")).status).toBe("closed");
    expect(await mailOfKind("EV-01", "final_headcount")).toHaveLength(1);
  });
});
