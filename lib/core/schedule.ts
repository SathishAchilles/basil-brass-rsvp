const MIN = 60_000;

export function closeAt(startedAtMs: number, windowMinutes: number): number {
  return startedAtMs + windowMinutes * MIN;
}

export interface ChaseState {
  /** Guest has sent any reply (clear or not). */
  replied: boolean;
  /** Guest declined / asked to stop: never emailed again. */
  declined: boolean;
  remindersSent: number; // 0..2
  /** Time of the previous invitation/reminder email. */
  lastChaseAt: number;
}

/**
 * Which reminder (1 or 2) is due now, or null. A reminder goes out one gap
 * after the previous email, at most two in total, and only if it falls
 * strictly before the window closes.
 */
export function reminderDue(
  s: ChaseState,
  gapMinutes: number,
  windowCloseMs: number,
  nowMs: number,
): 1 | 2 | null {
  if (s.replied || s.declined || s.remindersSent >= 2) return null;
  const due = s.lastChaseAt + gapMinutes * MIN;
  if (due >= windowCloseMs) return null;
  if (nowMs < due) return null;
  return (s.remindersSent + 1) as 1 | 2;
}

/**
 * VIP has not replied after the first reminder: host-only alert, due one
 * gap after reminder 1 was sent (and before close, where the no-reply
 * escalation takes over).
 */
export function vipSilenceAlertDue(
  s: { replied: boolean; remindersSent: number; reminder1At: number; alerted: boolean },
  gapMinutes: number,
  windowCloseMs: number,
  nowMs: number,
): boolean {
  if (s.replied || s.alerted || s.remindersSent < 1) return false;
  const due = s.reminder1At + gapMinutes * MIN;
  return nowMs >= due && due < windowCloseMs;
}

export function minutesLeft(closeMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((closeMs - nowMs) / MIN));
}
