import { timingSafeEqual } from "node:crypto";

// /api/tick does all time-based work and is driven by the backend (pg_cron + pg_net in
// production, an in-process timer locally), never by the dashboard. When CRON_SECRET is set,
// a caller must send "Authorization: Bearer <CRON_SECRET>". On Vercel the secret is required:
// without it the route refuses to run rather than being open to anyone.

export type TickAuth = { ok: true } | { ok: false; status: 401 | 503; error: string };

export function checkTickAuth(authorization: string | null, env: Record<string, string | undefined> = process.env): TickAuth {
  const secret = env.CRON_SECRET ?? "";
  if (!secret) {
    if (env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview") {
      return { ok: false, status: 503, error: "CRON_SECRET is not set on this deployment" };
    }
    return { ok: true }; // local development and tests
  }
  const got = Buffer.from(authorization ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, status: 401, error: "unauthorized" };
  return { ok: true };
}
