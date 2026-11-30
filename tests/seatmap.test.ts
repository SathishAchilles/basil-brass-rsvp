import { describe, it, expect } from "vitest";
import { buildSeats, hallLayout, layoutFor, tableLayout, TABLE_MAX } from "@/lib/core/seatmap";

describe("seat map", () => {
  it("[R06] fills seats in the given order and never draws more than the capacity", () => {
    const seats = buildSeats(6, [
      { guest_id: "V1", vip: true, seats: 2 },
      { guest_id: "G1", vip: false, seats: 3 },
      { guest_id: "G2", vip: false, seats: 2 }, // does not fit: left out, never overflows
      { guest_id: "G3", vip: false, seats: 1 },
    ]);
    expect(seats).toHaveLength(6);
    expect(seats.map((s) => `${s.guest_id ?? "-"}:${s.kind}`)).toEqual([
      "V1:vip", "V1:vipplus", "G1:guest", "G1:plus", "G1:plus", "G3:guest",
    ]);
  });

  it("[R07] VIP seats come first and a party's seats are contiguous", () => {
    const seats = buildSeats(10, [
      { guest_id: "V", vip: true, seats: 3 },
      { guest_id: "A", vip: false, seats: 2 },
    ]);
    expect(seats.slice(0, 3).every((s) => s.guest_id === "V")).toBe(true);
    expect(seats.filter((s) => s.guest_id === "A").map((s) => s.n)).toEqual([4, 5]);
    expect(seats.filter((s) => s.kind === "free")).toHaveLength(5);
    expect(seats.filter((s) => s.own).map((s) => s.guest_id)).toEqual(["V", "A"]);
  });

  it("uses a banquet table up to TABLE_MAX seats and an open hall above", () => {
    expect(layoutFor(14)).toBe("table");
    expect(layoutFor(TABLE_MAX)).toBe("table");
    expect(layoutFor(TABLE_MAX + 1)).toBe("hall");
    expect(layoutFor(120)).toBe("hall");
  });

  it("gives every seat a position, for any capacity", () => {
    for (const c of [1, 2, 3, 4, 5, 6, 13, 14, 20]) expect(tableLayout(c).positions, `table ${c}`).toHaveLength(c);
    for (const c of [21, 40, 87, 120]) expect(hallLayout(c).positions, `hall ${c}`).toHaveLength(c);
  });

  it("puts seat 1 at the head of the table and keeps neighbours adjacent in the hall", () => {
    const t = tableLayout(14);
    expect(t.positions[0].x).toBeLessThan(t.table.x);
    const h = hallLayout(40);
    for (let i = 1; i < h.positions.length; i++) {
      const a = h.positions[i - 1], b = h.positions[i];
      expect(Math.abs(a.col - b.col) + Math.abs(a.row - b.row), `seat ${i}->${i + 1}`).toBe(1);
    }
  });
});
