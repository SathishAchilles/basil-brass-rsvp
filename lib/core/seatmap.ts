// Seat map: turns the seating order into seats and lays them out for drawing.
// Seats carry no real table assignment; seat N is simply the Nth seat in seating
// priority order (VIPs first, then reply order), so the map always matches the headcount.

export type SeatKind = "vip" | "vipplus" | "guest" | "plus" | "free";

export interface SeatParty {
  guest_id: string;
  vip: boolean;
  /** Seats this party takes (guest plus plus-ones). */
  seats: number;
}

export interface Seat {
  /** 1-based seat number in priority order. */
  n: number;
  guest_id: string | null;
  kind: SeatKind;
  /** True on the guest's own seat; false on their plus-ones' seats. */
  own: boolean;
  /** 0 for the guest, 1.. for each plus-one. */
  plusIndex: number;
}

/** Events up to this many seats are drawn as one banquet table; larger ones as an open hall. */
export const TABLE_MAX = 20;

export function layoutFor(capacity: number): "table" | "hall" {
  return capacity <= TABLE_MAX ? "table" : "hall";
}

/** Fill `capacity` seats with parties in the given order. Parties that do not fit are left out. */
export function buildSeats(capacity: number, parties: SeatParty[]): Seat[] {
  const seats: Seat[] = [];
  for (const p of parties) {
    if (p.seats <= 0 || seats.length + p.seats > capacity) continue;
    for (let k = 0; k < p.seats; k++) {
      seats.push({
        n: seats.length + 1,
        guest_id: p.guest_id,
        kind: p.vip ? (k === 0 ? "vip" : "vipplus") : k === 0 ? "guest" : "plus",
        own: k === 0,
        plusIndex: k,
      });
    }
  }
  while (seats.length < capacity) seats.push({ n: seats.length + 1, guest_id: null, kind: "free", own: false, plusIndex: 0 });
  return seats;
}

export interface SeatPos {
  x: number;
  y: number;
  /** Rotation in degrees that turns the backrest away from the table (0 = backrest up). */
  rot: number;
}

/**
 * Banquet table, seats numbered clockwise from the head: S1 at the head (left end),
 * then along the top, the far end (when there are enough seats), and back along the bottom.
 */
export function tableLayout(capacity: number): { positions: SeatPos[]; width: number; height: number; table: { x: number; y: number; w: number; h: number } } {
  const head = capacity >= 1 ? 1 : 0;
  const far = capacity >= 4 ? 1 : 0;
  const rest = capacity - head - far;
  const top = Math.ceil(rest / 2);
  const bottom = rest - top;
  const per = Math.max(top, bottom, 1);
  const gap = 110;
  const tableW = per * gap + 30;
  const x0 = 140;
  const width = x0 * 2 + tableW;
  const height = 520;
  const table = { x: x0, y: 185, w: tableW, h: 150 };
  const cy = table.y + table.h / 2;
  const positions: SeatPos[] = [];
  const colX = (i: number) => x0 + 15 + gap / 2 + i * gap;
  if (head) positions.push({ x: x0 - 62, y: cy, rot: -90 });
  for (let i = 0; i < top; i++) positions.push({ x: colX(i), y: table.y - 62, rot: 0 });
  if (far) positions.push({ x: x0 + tableW + 62, y: cy, rot: 90 });
  for (let i = bottom - 1; i >= 0; i--) positions.push({ x: colX(i), y: table.y + table.h + 62, rot: 180 });
  return { positions, width, height, table };
}

/** Open hall: rows of seats filled from the head of the hall, snaking so parties stay together. */
export function hallLayout(capacity: number): { positions: (SeatPos & { row: number; col: number })[]; cols: number; rows: number; width: number; height: number } {
  const cols = Math.min(16, Math.max(8, Math.ceil(Math.sqrt(capacity * 2))));
  const rows = Math.ceil(capacity / cols);
  const dx = 54;
  const dy = 50;
  const x0 = 70;
  const y0 = 130;
  const positions: (SeatPos & { row: number; col: number })[] = [];
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      if (positions.length >= capacity) break;
      const col = r % 2 === 0 ? k : cols - 1 - k;
      positions.push({ x: x0 + col * dx, y: y0 + r * dy, rot: 180, row: r, col });
    }
  }
  return { positions, cols, rows, width: x0 * 2 + (cols - 1) * dx, height: y0 + rows * dy + 40 };
}
