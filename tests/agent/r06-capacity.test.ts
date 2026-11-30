import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, roster, eventRow, reply, advanceStepwise, finalBody, parseLines, parseTotal, START,
} from "../support/agentHarness";
import { resetDbForTests } from "@/lib/db";

// Case: "Anyone a guest brings takes a seat, so the venue capacity applies to guests and their
// plus-ones together. The venue can't hold more than its capacity."

const PARTY: Record<number, string> = {
  0: "Yes, just me.",
  1: "Yes, coming with my wife.",
  2: "Yes, bringing 2 friends.",
  3: "Yes, bringing 3 colleagues.",
  4: "Yes, bringing 4 family members.",
};

/** Small deterministic PRNG (mulberry32) so every run sees the same scenarios. */
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("R06 plus-ones take seats; never over capacity", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R06] a guest bringing their wife takes two seats", async () => {
    await upload({ guests: roster(2), event: eventRow({ capacity: 10 }) });
    await reply("EV-01", "G001", "Yes, coming with my wife.");
    await advanceStepwise(31);
    const body = (await finalBody("EV-01"))!;
    expect(parseLines(body).G001).toEqual({ status: "ATTENDING", seats: 2 });
    expect(parseTotal(body)).toBe(2);
  });

  it("[R06] 20 generated scenarios never seat more people than the venue holds", async () => {
    const rand = rng(20261201);
    for (let s = 0; s < 20; s++) {
      vi.setSystemTime(START);
      await resetDbForTests();
      const capacity = 4 + Math.floor(rand() * 7); // 4..10
      const n = 6 + Math.floor(rand() * 7); // 6..12
      await upload({ guests: roster(n, [1 + Math.floor(rand() * n)]), event: eventRow({ capacity }) });
      const wanted: Record<string, number> = {};
      for (let i = 1; i <= n; i++) {
        const id = `G${String(i).padStart(3, "0")}`;
        const pick = rand();
        if (pick < 0.65) {
          const plus = Math.floor(rand() * 5);
          wanted[id] = 1 + plus;
          await reply("EV-01", id, PARTY[plus]);
        } else if (pick < 0.8) {
          await reply("EV-01", id, "Can't make it, sorry.");
        }
        vi.setSystemTime(Date.now() + 1000);
      }
      await advanceStepwise(31);
      const body = (await finalBody("EV-01"))!;
      const lines = parseLines(body);
      const seated = Object.entries(lines).filter(([, l]) => l.status === "ATTENDING");
      const used = seated.reduce((t, [, l]) => t + l.seats, 0);
      expect(used, `scenario ${s}: capacity ${capacity}\n${body}`).toBeLessThanOrEqual(capacity);
      expect(parseTotal(body), `scenario ${s}`).toBe(used);
      for (const [id, l] of seated) expect(l.seats, `scenario ${s} ${id}`).toBe(wanted[id]);
    }
  });
});
