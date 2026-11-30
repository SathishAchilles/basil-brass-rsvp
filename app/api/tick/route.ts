import { NextResponse } from "next/server";
import { tick } from "@/lib/agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Safe to call as often as you like: every step is idempotent.
// Called by an external pinger every minute and by the dashboard while it is open.
async function run() {
  try {
    return NextResponse.json({ ok: true, ...(await tick()) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "unknown" }, { status: 500 });
  }
}
export const GET = run;
export const POST = run;
