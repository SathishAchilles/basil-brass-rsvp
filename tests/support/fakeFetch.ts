import { vi } from "vitest";
import { respond } from "./geminiScript";

type Extra = (url: string, init?: RequestInit) => Promise<Response | null> | Response | null;

/** Route Gemini calls to the scripted fake, and anything `extra` claims to it. Any other network call fails the test. */
export function installFakeGemini(extra?: Extra) {
  const base = process.env.GEMINI_BASE_URL!;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(base)) {
      const { status, json } = respond(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
    }
    const hit = extra ? await extra(url, init) : null;
    if (hit) return hit;
    throw new Error(`Unexpected network call in a test: ${url}`);
  });
}
