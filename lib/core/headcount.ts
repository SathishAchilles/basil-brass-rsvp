import type { SeatingLine } from "./types";

export function finalHeadcountSubject(eventId: string) {
  return `[${eventId}] Final headcount`;
}

/** One line per guest in the exact required form: "G001 | ATTENDING | 2". */
export function formatGuestLines(lines: SeatingLine[]): string {
  return lines.map((l) => `${l.guest_id} | ${l.status} | ${l.seats}`).join("\n");
}

export function totalHeadcount(lines: SeatingLine[]): number {
  return lines.reduce((s, l) => s + (l.status === "ATTENDING" ? l.seats : 0), 0);
}

/** Body of the host's Final headcount email (guest lines, then total, then dietary counts). */
export function formatFinalHeadcountBody(
  lines: SeatingLine[],
  dietary: Record<string, number>,
): string {
  const parts: string[] = [];
  parts.push(formatGuestLines(lines));
  parts.push("");
  parts.push(`Total headcount (including plus-ones): ${totalHeadcount(lines)}`);
  parts.push("");
  parts.push("Dietary requirements:");
  const entries = Object.entries(dietary);
  if (entries.length === 0) parts.push("none");
  else for (const [k, n] of entries) parts.push(`${k}: ${n}`);
  return parts.join("\n");
}
