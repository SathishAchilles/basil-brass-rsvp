import { NextResponse } from "next/server";
import { q } from "@/lib/db";
import { tick } from "@/lib/agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Tests only. Moves one event's stored times back by `minutes`, which is the same as the clock
// moving forward, then runs one tick. Answers 404 and changes nothing unless ENABLE_TEST_ROUTES=1.
export async function POST(req: Request) {
  if (process.env.ENABLE_TEST_ROUTES !== "1") {
    return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
  }
  const { eventId, minutes } = (await req.json()) as { eventId?: unknown; minutes?: unknown };
  const m = Number(minutes);
  if (typeof eventId !== "string" || !Number.isFinite(m) || m <= 0) {
    return NextResponse.json({ ok: false, error: "Expected { eventId: string, minutes: number > 0 }" }, { status: 400 });
  }
  const ms = m * 60_000;
  await q(`UPDATE events SET started_at=started_at-$2, close_at=close_at-$2 WHERE event_id=$1`, [eventId, ms]);
  await q(
    `UPDATE guests SET
       last_chase_at = last_chase_at - $2,
       reminder1_at = reminder1_at - $2,
       clear_at = clear_at - $2,
       last_reply_at = last_reply_at - $2
     WHERE event_id=$1`,
    [eventId, ms],
  );
  return NextResponse.json({ ok: true, ...(await tick({ flush: true, source: "test-advance" })) });
}
