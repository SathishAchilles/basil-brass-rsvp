import type { ReplyReading, ReplyStatus } from "./types";
import { MAX_AUTO_PLUS_ONES } from "./seating";

const STATUSES: ReplyStatus[] = ["yes", "no", "maybe", "unclear", "stop_contact"];

function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || /^(none|n\/a|na|no|nil|null|nothing|-)$/i.test(t)) return null;
  return t;
}

/**
 * Turn whatever the AI returned into a safe ReplyReading. Never throws.
 * - unknown status => unclear
 * - a "yes" with no plus-one number => 0 plus-ones
 * - more than 4 plus-ones => not auto-seated, host must review
 */
export function normalizeReading(raw: unknown): ReplyReading {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const status = STATUSES.includes(o.status as ReplyStatus) ? (o.status as ReplyStatus) : "unclear";

  let plus: number | null = null;
  if (typeof o.plus_ones === "number" && Number.isFinite(o.plus_ones)) {
    plus = Math.max(0, Math.round(o.plus_ones));
  } else if (typeof o.plus_ones === "string" && /^\d+$/.test(o.plus_ones.trim())) {
    plus = Number(o.plus_ones.trim());
  }

  let basis: "stated" | "assumed" | null =
    o.plus_one_basis === "stated" || o.plus_one_basis === "assumed" ? o.plus_one_basis : null;

  let needsReview = o.needs_host_review === true;
  let reason = typeof o.reason === "string" ? o.reason : "";

  if (status === "yes") {
    if (plus === null) {
      plus = 0;
      basis = null;
    } else if (!basis) basis = "stated";
    if (plus > MAX_AUTO_PLUS_ONES) {
      needsReview = true;
      reason = (reason ? reason + " " : "") + `Party has ${plus} plus-ones (more than ${MAX_AUTO_PLUS_ONES}); host must decide.`;
    }
  } else {
    // Non-yes replies carry no seats.
    if (status === "no" || status === "stop_contact") plus = 0;
  }

  return {
    status,
    plus_ones: plus,
    plus_one_basis: basis,
    dietary_own: str(o.dietary_own),
    dietary_plus_ones: str(o.dietary_plus_ones),
    needs_host_review: needsReview,
    reason,
  };
}

/** A reply that fixes the guest's answer (as opposed to maybe/unclear). */
export function isClear(s: ReplyStatus): boolean {
  return s === "yes" || s === "no" || s === "stop_contact";
}
