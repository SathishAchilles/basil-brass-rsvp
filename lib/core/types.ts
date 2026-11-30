// Shared types for the pure (database-free, UI-free) core logic.

export type CellValue = string | number | boolean | null;

export interface RawCell {
  value: CellValue;
  /** Excel error such as "#REF!" when the cell holds a formula error. */
  error?: string;
}

export interface RawSheet {
  name: string;
  /** rows[0] is Excel row 1. Missing cells are null cells. */
  rows: RawCell[][];
}

export interface RawWorkbook {
  sheets: RawSheet[];
}

export interface EventInfo {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
}

export interface GuestRow {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  event?: EventInfo;
  guests?: GuestRow[];
  /** A well-formed host email was found even if the rest of the file is bad. */
  hostEmail?: string;
  /** Best-effort event id for subject lines, even when the file is rejected. */
  eventIdGuess?: string;
}

// ---- Replies ----------------------------------------------------------------

export type ReplyStatus = "yes" | "no" | "maybe" | "unclear" | "stop_contact";

export interface ReplyReading {
  status: ReplyStatus;
  plus_ones: number | null;
  plus_one_basis: "stated" | "assumed" | null;
  /** Dietary needs of the guest, as written (null when none mentioned). */
  dietary_own: string | null;
  /** Dietary needs of each plus-one, as written. Equal to own unless the guest said a need is only theirs. */
  dietary_plus_ones: string | null;
  needs_host_review: boolean;
  reason: string;
}

// ---- Seating ----------------------------------------------------------------

export type FinalStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";

/** Everything seating needs to know about a guest at window close. */
export interface SeatingGuest {
  guest_id: string;
  name: string;
  vip: boolean;
  /** The guest's current clear answer, or "none" if they never gave one. */
  answer: "yes" | "no" | "none";
  /** Guest asked to be left alone (counts as DECLINED). */
  stopped: boolean;
  /** Plus-ones asked for (already resolved/clamped). */
  plus_ones: number;
  /** Over-4 party that the host has not accepted: never auto-seated. */
  needs_host_decision: boolean;
  /** Host explicitly declined this guest. */
  host_declined: boolean;
  /** Sort key: ms timestamp of the reply that made the answer clear. */
  clear_at: number;
}

export interface SeatingLine {
  guest_id: string;
  name: string;
  status: FinalStatus;
  seats: number; // seats used when ATTENDING, else 0
}

export interface SeatingResult {
  lines: SeatingLine[]; // same order as the input guests
  seatsUsed: number;
  capacity: number;
  vipSeatDemand: number;
  vipsExceedCapacity: boolean;
  seatedOrder: string[]; // guest ids in the order seats were granted
  waitlistOrder: string[]; // guest ids in the order they were tried
}
