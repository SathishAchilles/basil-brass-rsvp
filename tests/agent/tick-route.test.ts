import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { beforeEachAgent, afterEachAgent, upload, roster, eventRow } from "../support/agentHarness";
import { GET, POST } from "@/app/api/tick/route";
import { buildState } from "@/lib/state";

const SECRET = "t".repeat(48);
const call = (fn: typeof POST, headers: Record<string, string> = {}) => fn(new Request("http://x/api/tick", { method: "POST", headers }));

describe("/api/tick is driven by the backend scheduler", () => {
  beforeEach(beforeEachAgent);
  afterEach(() => {
    delete process.env.CRON_SECRET;
    delete process.env.VERCEL_ENV;
    afterEachAgent();
  });

  it("with CRON_SECRET set, a call without the bearer token is refused and does no work", async () => {
    process.env.CRON_SECRET = SECRET;
    await upload({ guests: roster(1), event: eventRow() });
    const r = await call(POST);
    expect(r.status).toBe(401);
    expect((await buildState()).scheduler).toBeNull();
  });

  it("pg_cron's call (bearer token + x-tick-source) runs the tick and leaves a heartbeat the dashboard shows", async () => {
    process.env.CRON_SECRET = SECRET;
    await upload({ guests: roster(1), event: eventRow() });
    const r = await call(GET, { authorization: `Bearer ${SECRET}`, "x-tick-source": "pg_cron" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, events: 1 });
    const s = (await buildState()).scheduler!;
    expect(s.source).toBe("pg_cron");
    expect(Date.now() - s.lastAt).toBeLessThan(5_000);
  });

  it("a production deployment without CRON_SECRET refuses to run instead of being open", async () => {
    process.env.VERCEL_ENV = "production";
    const r = await call(POST);
    expect(r.status).toBe(503);
  });
});
