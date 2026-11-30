import { vi } from "vitest";
import { respond } from "./geminiScript";

/** Route Gemini calls to the scripted fake. Any other network call fails the test. */
export function installFakeGemini() {
  const base = process.env.GEMINI_BASE_URL!;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(base)) throw new Error(`Unexpected network call in a test: ${url}`);
    const { status, json } = respond(JSON.parse(String(init?.body ?? "{}")));
    return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
  });
}
