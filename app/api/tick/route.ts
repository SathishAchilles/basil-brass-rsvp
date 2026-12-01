import { NextResponse } from "next/server";
import { tick } from "@/lib/agent";
import { checkTickAuth } from "@/lib/tickAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// All time-based work: inbox, reminders, VIP heads-up, window close, outbox. Idempotent: every
// step claims its work atomically, so overlapping or repeated calls never double-send.
// Called by pg_cron + pg_net every 30 seconds in production (see scripts/pg-cron.ts), and by the
// local scheduler in development. The dashboard never calls it.
async function run(req: Request) {
  const auth = checkTickAuth(req.headers.get("authorization"));
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const source = (req.headers.get("x-tick-source") ?? "http").slice(0, 32);
  try {
    return NextResponse.json({ ok: true, ...(await tick({ source })) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "unknown" }, { status: 500 });
  }
}
export const GET = run;
export const POST = run;
