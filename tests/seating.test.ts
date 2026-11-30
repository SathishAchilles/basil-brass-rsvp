import { describe, it, expect } from "vitest";
import { computeSeating, compareForSeating, vipSeatDemand } from "@/lib/core/seating";
import type { SeatingGuest } from "@/lib/core/types";

let n = 0;
const g = (over: Partial<SeatingGuest> & { guest_id: string }): SeatingGuest => ({
  name: over.guest_id,
  vip: false,
  answer: "yes",
  stopped: false,
  plus_ones: 0,
  needs_host_decision: false,
  host_declined: false,
  clear_at: ++n * 1000,
  ...over,
});
const st = (r: ReturnType<typeof computeSeating>) =>
  Object.fromEntries(r.lines.map((l) => [l.guest_id, l.status + ":" + l.seats]));

describe("seating", () => {
  it("[R07] VIP first regardless of reply time", () => {
    const r = computeSeating([g({ guest_id: "A", clear_at: 1 }), g({ guest_id: "V", vip: true, clear_at: 999 })], 1);
    expect(st(r)).toEqual({ A: "WAITLISTED:0", V: "ATTENDING:1" });
  });
  it("[R07] others by reply time (earliest first)", () => {
    const r = computeSeating(
      [g({ guest_id: "late", clear_at: 50 }), g({ guest_id: "early", clear_at: 10 }), g({ guest_id: "mid", clear_at: 30 })],
      2,
    );
    expect(r.seatedOrder).toEqual(["early", "mid"]);
    expect(st(r).late).toBe("WAITLISTED:0");
  });
  it("tie-break: single before party, then alphabetical", () => {
    const t = 5000;
    const guests = [
      g({ guest_id: "1", name: "Zed", plus_ones: 0, clear_at: t }),
      g({ guest_id: "2", name: "Amy", plus_ones: 2, clear_at: t }),
      g({ guest_id: "3", name: "Bob", plus_ones: 0, clear_at: t }),
      g({ guest_id: "4", name: "Cal", plus_ones: 1, clear_at: t }),
    ];
    expect([...guests].sort(compareForSeating).map((x) => x.name)).toEqual(["Bob", "Zed", "Amy", "Cal"]);
  });
  it("[R06] plus-ones take seats", () => {
    const r = computeSeating([g({ guest_id: "A", plus_ones: 2 })], 3);
    expect(st(r).A).toBe("ATTENDING:3");
    expect(r.seatsUsed).toBe(3);
  });
  it("[R06][R07] party that does not fit is waitlisted whole, later smaller parties still fit", () => {
    const r = computeSeating(
      [g({ guest_id: "A", clear_at: 1 }), g({ guest_id: "P", plus_ones: 3, clear_at: 2 }), g({ guest_id: "S", clear_at: 3 })],
      3,
    );
    expect(st(r)).toEqual({ A: "ATTENDING:1", P: "WAITLISTED:0", S: "ATTENDING:1" });
    expect(r.seatsUsed).toBe(2);
  });
  it("[R06] capacity is never exceeded", () => {
    const guests = Array.from({ length: 30 }, (_, i) => g({ guest_id: "G" + i, plus_ones: i % 4 }));
    const r = computeSeating(guests, 25);
    expect(r.seatsUsed).toBeLessThanOrEqual(25);
  });
  it("[R06][R07] VIPs exceeding capacity: some VIPs waitlisted, flagged, non-VIPs fill leftovers", () => {
    const guests = [
      g({ guest_id: "V1", vip: true, plus_ones: 2, clear_at: 1 }),
      g({ guest_id: "V2", vip: true, plus_ones: 2, clear_at: 2 }),
      g({ guest_id: "N", clear_at: 0 }),
    ];
    const r = computeSeating(guests, 5);
    expect(r.vipsExceedCapacity).toBe(true);
    expect(r.vipSeatDemand).toBe(6);
    expect(st(r)).toEqual({ V1: "ATTENDING:3", V2: "WAITLISTED:0", N: "ATTENDING:1" });
  });
  it("over-4 party not accepted by host is never auto-seated", () => {
    const r = computeSeating([g({ guest_id: "B", plus_ones: 6, needs_host_decision: true })], 100);
    expect(st(r).B).toBe("WAITLISTED:0");
  });
  it("host accepted over-4 party is seated normally", () => {
    const r = computeSeating([g({ guest_id: "B", plus_ones: 6, needs_host_decision: false })], 100);
    expect(st(r).B).toBe("ATTENDING:7");
  });
  it("statuses for declined, stopped, silent, host-declined", () => {
    const r = computeSeating(
      [
        g({ guest_id: "N", answer: "no" }),
        g({ guest_id: "S", answer: "none", stopped: true }),
        g({ guest_id: "Q", answer: "none" }),
        g({ guest_id: "H", host_declined: true }),
      ],
      10,
    );
    expect(st(r)).toEqual({ N: "DECLINED:0", S: "DECLINED:0", Q: "NO_REPLY:0", H: "DECLINED:0" });
  });
  it("[R07] a waitlisted guest moves up when an earlier guest cancels (one pass)", () => {
    const before = computeSeating([g({ guest_id: "A", clear_at: 1 }), g({ guest_id: "B", clear_at: 2 })], 1);
    expect(st(before).B).toBe("WAITLISTED:0");
    const after = computeSeating(
      [g({ guest_id: "A", answer: "no", clear_at: 1 }), g({ guest_id: "B", clear_at: 2 })],
      1,
    );
    expect(st(after).B).toBe("ATTENDING:1");
  });
  it("result lines keep input order", () => {
    const r = computeSeating([g({ guest_id: "Z" }), g({ guest_id: "A" })], 5);
    expect(r.lines.map((l) => l.guest_id)).toEqual(["Z", "A"]);
  });
  it("vipSeatDemand counts only seat-eligible VIP yeses", () => {
    expect(
      vipSeatDemand([
        g({ guest_id: "1", vip: true, plus_ones: 1 }),
        g({ guest_id: "2", vip: true, answer: "no" }),
        g({ guest_id: "3", vip: true, plus_ones: 6, needs_host_decision: true }),
        g({ guest_id: "4" }),
      ]),
    ).toBe(2);
  });
});
