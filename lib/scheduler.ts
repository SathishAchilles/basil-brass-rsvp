// Local stand-in for pg_cron: while a long-running Node server is up (next dev / next start,
// not Vercel), run the same tick on a timer so reminders and closes never depend on a browser.
// TICK_INTERVAL_SECONDS: unset = 30, "0" = off (the Playwright run drives time itself).

export function localTickSeconds(env: Record<string, string | undefined> = process.env): number {
  if (env.VERCEL) return 0; // on Vercel, pg_cron calls /api/tick
  const raw = env.TICK_INTERVAL_SECONDS;
  if (raw === undefined || raw === "") return 30;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Run `job` every `seconds`, never two at once. Returns a stop function, or null when off. */
export function startLocalScheduler(seconds: number, job: () => Promise<unknown>): (() => void) | null {
  if (!seconds) return null;
  let running = false;
  const t = setInterval(async () => {
    if (running) return; // the previous tick is still sending mail
    running = true;
    try {
      await job();
    } catch (e) {
      console.error("local scheduler tick failed", e);
    } finally {
      running = false;
    }
  }, seconds * 1000);
  t.unref?.();
  return () => clearInterval(t);
}
