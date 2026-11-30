import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installFakeGemini } from "../support/fakeFetch";
import { GEMINI_FAIL } from "../support/geminiScript";
import { readReply } from "@/lib/ai";

const input = (replyText: string) => ({ guestName: "Asha Rao", vip: false, eventName: "Launch Dinner", thread: [], replyText });

describe("Gemini seam", () => {
  beforeEach(() => installFakeGemini());
  afterEach(() => vi.unstubAllGlobals());

  it("[R12] a scripted reply is read through the configured Gemini endpoint", async () => {
    const r = await readReply(input("Yes, bringing 2 friends."));
    expect(r.source).toBe("gemini");
    expect(r.status).toBe("yes");
    expect(r.plus_ones).toBe(2);
  });

  it("[R12] when Gemini fails the keyword fallback still reads the reply", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await readReply(input(GEMINI_FAIL));
    expect(r.source).toBe("fallback");
    expect(r.status).toBe("unclear");
    err.mockRestore();
  });
});
