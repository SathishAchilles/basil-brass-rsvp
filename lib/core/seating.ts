import type { SeatingGuest, SeatingLine, SeatingResult } from "./types";

/** Max plus-ones that are taken as stated. More than this goes to the host. */
export const MAX_AUTO_PLUS_ONES = 4;

/** Safe assumptions for vague plus-ones (number of plus-ones). */
export const ASSUMED_PLUS_ONES = { family: 3, friends: 2, spouse: 1 } as const;

/**
 * Seating order: VIPs first (regardless of reply time), then by the time of the
 * reply that made the answer clear. Exact ties: single guests before parties
 * with plus-ones, then alphabetical by name (then guest_id for determinism).
 */
export function compareForSeating(a: SeatingGuest, b: SeatingGuest): number {
  if (a.vip !== b.vip) return a.vip ? -1 : 1;
  if (a.clear_at !== b.clear_at) return a.clear_at - b.clear_at;
  const aParty = a.plus_ones > 0 ? 1 : 0;
  const bParty = b.plus_ones > 0 ? 1 : 0;
  if (aParty !== bParty) return aParty - bParty;
  const n = a.name.localeCompare(b.name, "en", { sensitivity: "base" });
  if (n !== 0) return n;
  return a.guest_id.localeCompare(b.guest_id);
}

/**
 * Decide every seat in one pass (done at window close, so a waitlisted
 * guest can move up if someone cancelled earlier). A party that does not
 * fit in the remaining seats is waitlisted whole.
 */
export function computeSeating(guests: SeatingGuest[], capacity: number): SeatingResult {
  const result = new Map<string, SeatingLine>();
  const eligible: SeatingGuest[] = [];

  for (const g of guests) {
    if (g.stopped || g.answer === "no" || g.host_declined) {
      result.set(g.guest_id, { guest_id: g.guest_id, name: g.name, status: "DECLINED", seats: 0 });
    } else if (g.answer === "none") {
      result.set(g.guest_id, { guest_id: g.guest_id, name: g.name, status: "NO_REPLY", seats: 0 });
    } else if (g.needs_host_decision) {
      // Party over 4 plus-ones that the host has not accepted: never auto-seated.
      result.set(g.guest_id, { guest_id: g.guest_id, name: g.name, status: "WAITLISTED", seats: 0 });
    } else {
      eligible.push(g);
    }
  }

  const ordered = [...eligible].sort(compareForSeating);
  let remaining = capacity;
  const seatedOrder: string[] = [];
  const waitlistOrder: string[] = [];
  for (const g of ordered) {
    const need = 1 + g.plus_ones;
    if (need <= remaining) {
      remaining -= need;
      seatedOrder.push(g.guest_id);
      result.set(g.guest_id, { guest_id: g.guest_id, name: g.name, status: "ATTENDING", seats: need });
    } else {
      // Waitlisted whole; later (smaller) parties may still fit.
      waitlistOrder.push(g.guest_id);
      result.set(g.guest_id, { guest_id: g.guest_id, name: g.name, status: "WAITLISTED", seats: 0 });
    }
  }

  const vipSeatDemand = eligible.filter((g) => g.vip).reduce((s, g) => s + 1 + g.plus_ones, 0);
  return {
    lines: guests.map((g) => result.get(g.guest_id)!),
    seatsUsed: capacity - remaining,
    capacity,
    vipSeatDemand,
    vipsExceedCapacity: vipSeatDemand > capacity,
    seatedOrder,
    waitlistOrder,
  };
}

/** Seat demand of VIPs who currently answered yes (used for the immediate over-capacity alert). */
export function vipSeatDemand(guests: SeatingGuest[]): number {
  return guests
    .filter((g) => g.vip && g.answer === "yes" && !g.stopped && !g.host_declined && !g.needs_host_decision)
    .reduce((s, g) => s + 1 + g.plus_ones, 0);
}
