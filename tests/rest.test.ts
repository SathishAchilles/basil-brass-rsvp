import { describe, it, expect } from "vitest";
import { normalizeReading } from "@/lib/core/reply";
import { countDietary, fallbackCategories } from "@/lib/core/dietary";
import {
  formatFinalHeadcountBody,
  formatGuestLines,
  finalHeadcountSubject,
  totalHeadcount,
} from "@/lib/core/headcount";
import { closeAt, reminderDue, vipSilenceAlertDue } from "@/lib/core/schedule";

describe("reply normalisation", () => {
  it("yes without number => 0 plus-ones", () => {
    const r = normalizeReading({ status: "yes" });
    expect(r.plus_ones).toBe(0);
    expect(r.needs_host_review).toBe(false);
  });
  it("up to 4 plus-ones taken as stated", () => {
    const r = normalizeReading({ status: "yes", plus_ones: 4, plus_one_basis: "stated" });
    expect(r.plus_ones).toBe(4);
    expect(r.needs_host_review).toBe(false);
  });
  it("more than 4 plus-ones needs host review", () => {
    const r = normalizeReading({ status: "yes", plus_ones: 5 });
    expect(r.needs_host_review).toBe(true);
    expect(r.reason).toMatch(/5 plus-ones/);
  });
  it("garbage becomes unclear", () => {
    expect(normalizeReading("nonsense").status).toBe("unclear");
    expect(normalizeReading({ status: "perhaps" }).status).toBe("unclear");
    expect(normalizeReading(null).status).toBe("unclear");
  });
  it("stop_contact carries zero plus-ones; 'none' dietary dropped", () => {
    const r = normalizeReading({ status: "stop_contact", plus_ones: 3, dietary_own: "none" });
    expect(r.plus_ones).toBe(0);
    expect(r.dietary_own).toBeNull();
  });
});

describe("dietary", () => {
  it("veg and vegetarian become one category", () => {
    expect(fallbackCategories("veg")).toEqual(["vegetarian"]);
    expect(fallbackCategories("Vegetarian")).toEqual(["vegetarian"]);
  });
  it("counts own and plus-ones per person", () => {
    const c = countDietary([
      { own: "veg", plus_ones: "veg", plus_one_count: 2 },
      { own: "vegetarian", plus_ones: null, plus_one_count: 1 },
      { own: "gluten free, nut allergy", plus_ones: null, plus_one_count: 0 },
    ]);
    expect(c).toEqual({ vegetarian: 4, "gluten-free": 1, "nut allergy": 1 });
  });
  it("uses the AI category map when provided", () => {
    const c = countDietary([{ own: "no onion or garlic", plus_ones: null, plus_one_count: 0 }], {
      "no onion or garlic": ["jain"],
    });
    expect(c).toEqual({ jain: 1 });
  });
});

describe("final headcount format", () => {
  const lines = [
    { guest_id: "G001", name: "A", status: "ATTENDING" as const, seats: 2 },
    { guest_id: "G002", name: "B", status: "DECLINED" as const, seats: 0 },
    { guest_id: "G003", name: "C", status: "WAITLISTED" as const, seats: 0 },
    { guest_id: "G004", name: "D", status: "NO_REPLY" as const, seats: 0 },
  ];
  it("[R09] exact guest lines", () => {
    expect(formatGuestLines(lines)).toBe(
      "G001 | ATTENDING | 2\nG002 | DECLINED | 0\nG003 | WAITLISTED | 0\nG004 | NO_REPLY | 0",
    );
  });
  it("[R09] subject starts with event id", () => {
    expect(finalHeadcountSubject("EV-01")).toBe("[EV-01] Final headcount");
  });
  it("[R09] total counts seated only; dietary lines follow", () => {
    expect(totalHeadcount(lines)).toBe(2);
    const body = formatFinalHeadcountBody(lines, { vegetarian: 2, "nut allergy": 1 });
    expect(body.startsWith("G001 | ATTENDING | 2\n")).toBe(true);
    expect(body).toContain("Total headcount (including plus-ones): 2");
    expect(body).toContain("vegetarian: 2");
    expect(body).toContain("nut allergy: 1");
  });
  it("[R09] no dietary needs", () => {
    expect(formatFinalHeadcountBody(lines, {})).toContain("Dietary requirements:\nnone");
  });
});

describe("scheduling", () => {
  const t0 = 1_000_000;
  const MIN = 60000;
  const base = { replied: false, declined: false, remindersSent: 0, lastChaseAt: t0 };
  const close = closeAt(t0, 30);
  it("[R03] close time", () => expect(close).toBe(t0 + 30 * MIN));
  it("[R03] reminder 1 due one gap after the invitation", () => {
    expect(reminderDue(base, 10, close, t0 + 9 * MIN)).toBeNull();
    expect(reminderDue(base, 10, close, t0 + 10 * MIN)).toBe(1);
  });
  it("[R03] reminder 2 one gap after reminder 1, and never a third", () => {
    const s1 = { ...base, remindersSent: 1, lastChaseAt: t0 + 10 * MIN };
    expect(reminderDue(s1, 10, close, t0 + 19 * MIN)).toBeNull();
    expect(reminderDue(s1, 10, close, t0 + 20 * MIN)).toBe(2);
    expect(reminderDue({ ...base, remindersSent: 2, lastChaseAt: t0 + 20 * MIN }, 10, close, t0 + 29 * MIN)).toBeNull();
  });
  it("[R03] no reminder for guests who replied or declined", () => {
    expect(reminderDue({ ...base, replied: true }, 10, close, t0 + 11 * MIN)).toBeNull();
    expect(reminderDue({ ...base, declined: true }, 10, close, t0 + 11 * MIN)).toBeNull();
  });
  it("[R03] no reminder that would land on or after close", () => {
    expect(reminderDue(base, 30, close, t0 + 31 * MIN)).toBeNull();
    expect(reminderDue(base, 40, close, t0 + 41 * MIN)).toBeNull();
  });
  it("VIP silence alert one gap after reminder 1", () => {
    const s = { replied: false, remindersSent: 1, reminder1At: t0 + 10 * MIN, alerted: false };
    expect(vipSilenceAlertDue(s, 10, close, t0 + 19 * MIN)).toBe(false);
    expect(vipSilenceAlertDue(s, 10, close, t0 + 20 * MIN)).toBe(true);
    expect(vipSilenceAlertDue({ ...s, alerted: true }, 10, close, t0 + 25 * MIN)).toBe(false);
    expect(vipSilenceAlertDue({ ...s, replied: true }, 10, close, t0 + 25 * MIN)).toBe(false);
  });
});
