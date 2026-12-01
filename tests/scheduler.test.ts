import { describe, it, expect, vi, afterEach } from "vitest";
import { checkTickAuth } from "@/lib/tickAuth";
import { localTickSeconds, startLocalScheduler } from "@/lib/scheduler";

const SECRET = "s".repeat(40);

describe("/api/tick auth", () => {
  it("is open locally when no secret is configured (tests and next dev)", () => {
    expect(checkTickAuth(null, {})).toEqual({ ok: true });
  });
  it("refuses to run on Vercel without a secret rather than being open to anyone", () => {
    expect(checkTickAuth(null, { VERCEL_ENV: "production" })).toMatchObject({ ok: false, status: 503 });
    expect(checkTickAuth(null, { VERCEL_ENV: "preview" })).toMatchObject({ ok: false, status: 503 });
  });
  it("with a secret, only the exact bearer token gets in", () => {
    const env = { CRON_SECRET: SECRET, VERCEL_ENV: "production" };
    expect(checkTickAuth(null, env)).toMatchObject({ ok: false, status: 401 });
    expect(checkTickAuth(`Bearer ${SECRET}x`, env)).toMatchObject({ ok: false, status: 401 });
    expect(checkTickAuth(`bearer ${SECRET}`, env)).toMatchObject({ ok: false, status: 401 });
    expect(checkTickAuth(SECRET, env)).toMatchObject({ ok: false, status: 401 });
    expect(checkTickAuth(`Bearer ${SECRET}`, env)).toEqual({ ok: true });
  });
});

describe("local scheduler (stand-in for pg_cron outside Vercel)", () => {
  afterEach(() => vi.useRealTimers());

  it("runs every 30 seconds by default, can be turned off, and never runs on Vercel", () => {
    expect(localTickSeconds({})).toBe(30);
    expect(localTickSeconds({ TICK_INTERVAL_SECONDS: "10" })).toBe(10);
    expect(localTickSeconds({ TICK_INTERVAL_SECONDS: "0" })).toBe(0);
    expect(localTickSeconds({ TICK_INTERVAL_SECONDS: "nonsense" })).toBe(0);
    expect(localTickSeconds({ VERCEL: "1" })).toBe(0);
  });

  it("calls the tick on its interval and never starts a second one while the first is still running", async () => {
    vi.useFakeTimers();
    let runs = 0;
    let release!: () => void;
    const job = vi.fn(() => {
      runs++;
      return new Promise<void>((r) => (release = r));
    });
    const stop = startLocalScheduler(10, job)!;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000); // still running: skipped
    expect(runs).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runs).toBe(2);
    stop();
    release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runs).toBe(2);
  });

  it("is off when the interval is 0", () => {
    expect(startLocalScheduler(0, async () => {})).toBeNull();
  });
});
