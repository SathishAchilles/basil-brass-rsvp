import { NextResponse, after } from "next/server";
import { handleUpload } from "@/lib/agent";
import { flushOutbox } from "@/lib/email";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, errors: ["Invalid file: no file was uploaded"], warnings: [] }, { status: 400 });
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const out = await handleUpload(buf, file.name);
    after(() => flushOutbox(50_000).catch((e) => console.error("flush failed", e)));
    return NextResponse.json(out);
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { ok: false, errors: ["The server could not process this upload: " + (e instanceof Error ? e.message : "unknown error")], warnings: [] },
      { status: 500 },
    );
  }
}
