import { NextResponse, after } from "next/server";
import { decideAlert, type Decision } from "@/lib/agent";
import { flushOutbox } from "@/lib/email";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { decision } = await req.json();
    if (!["accept", "decline", "hold"].includes(decision)) {
      return NextResponse.json({ ok: false, message: "decision must be accept, decline or hold" }, { status: 400 });
    }
    const out = await decideAlert(Number(id), decision as Decision);
    after(() => flushOutbox(50_000).catch((e) => console.error("flush failed", e)));
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ ok: false, message: e instanceof Error ? e.message : "unknown" }, { status: 500 });
  }
}
