import { NextResponse, after } from "next/server";
import { processReply, ReplyError } from "@/lib/agent";
import { flushOutbox } from "@/lib/email";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const { eventId, guestId, text } = await req.json();
    const out = await processReply(String(eventId), String(guestId), String(text ?? ""));
    after(() => flushOutbox(50_000).catch((e) => console.error("flush failed", e)));
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    const status = e instanceof ReplyError ? 400 : 500;
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "unknown error" }, { status });
  }
}
