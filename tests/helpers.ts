import ExcelJS from "exceljs";

export type Row = (string | number | null)[];
export interface Spec {
  guests?: Row[] | null; // includes header row; null = omit sheet
  event?: Row[] | null;
  guestsName?: string;
  eventName?: string;
}

export const GOOD_GUESTS: Row[] = [
  ["guest_id", "name", "email", "vip"],
  ["G001", "Asha Rao", "asha@example.com", "No"],
  ["G002", "Bilal Khan", "bilal@example.com", "No"],
  ["G003", "Chitra Iyer", "chitra@example.com", "Yes"],
];
export const GOOD_EVENT: Row[] = [
  ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"],
  ["EV-01", "Launch Dinner", 10, "host@example.com", 5, 30],
];

export async function makeXlsx(spec: Spec = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const g = spec.guests === undefined ? GOOD_GUESTS : spec.guests;
  const e = spec.event === undefined ? GOOD_EVENT : spec.event;
  if (g) {
    const ws = wb.addWorksheet(spec.guestsName ?? "Guests");
    g.forEach((r) => ws.addRow(r));
  }
  if (e) {
    const ws = wb.addWorksheet(spec.eventName ?? "Event");
    e.forEach((r) => ws.addRow(r));
  }
  if (!g && !e) wb.addWorksheet("Other");
  return Buffer.from(await wb.xlsx.writeBuffer());
}
