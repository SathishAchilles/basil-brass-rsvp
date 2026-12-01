// Starts the local scheduler when a long-running Node server boots (not on Vercel, where
// pg_cron + pg_net call /api/tick). See lib/scheduler.ts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { localTickSeconds, startLocalScheduler } = await import("./lib/scheduler");
  const seconds = localTickSeconds();
  if (!seconds) return;
  const g = globalThis as { __bbScheduler?: () => void };
  if (g.__bbScheduler) return; // dev server reloads
  const { tick } = await import("./lib/agent");
  g.__bbScheduler = startLocalScheduler(seconds, () => tick({ source: "local" })) ?? undefined;
  console.log(`[scheduler] local tick every ${seconds}s (TICK_INTERVAL_SECONDS=0 turns it off)`);
}
