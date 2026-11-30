import ExcelJS from "exceljs";
import fs from "node:fs";
import path from "node:path";

type Row = (string | number | null)[];
const OUT = path.join(process.cwd(), "public", "samples");
fs.mkdirSync(OUT, { recursive: true });

const GH = ["guest_id", "name", "email", "vip"];
const EH = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];

async function write(file: string, guests: Row[] | null, event: Row[] | null) {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of [["Guests", guests], ["Event", event]] as const) {
    if (!rows) continue;
    const ws = wb.addWorksheet(name);
    rows.forEach((r) => ws.addRow(r));
    ws.getRow(1).font = { bold: true };
    ws.columns.forEach((c) => (c.width = 28));
  }
  if (!guests && !event) wb.addWorksheet("Other");
  await wb.xlsx.writeFile(path.join(OUT, file));
  console.log("wrote", file);
}

const NAMES = [
  "Aarav Mehta", "Bhavna Shah", "Charu Nair", "Dev Kapoor", "Esha Joshi", "Farhan Qureshi",
  "Gauri Patil", "Harsh Vora", "Ishita Rao", "Jay Deshmukh", "Kavya Menon", "Lakshya Bose",
  "Meera Iyer", "Neil D'Souza", "Ojas Kulkarni", "Pooja Sinha",
];
const guests = (n: number, vips: number[]): Row[] => [
  GH,
  ...NAMES.slice(0, n).map((nm, i) => [
    "G" + String(i + 1).padStart(3, "0"),
    nm,
    nm.toLowerCase().replace(/[^a-z]+/g, ".") + "@example.com",
    vips.includes(i + 1) ? "Yes" : "No",
  ]),
];
const ev = (id: string, name: string, cap: number, gap: number, win: number): Row[] => [EH, [id, name, cap, "host@basilbrass.example", gap, win]];

async function main() {
  // Demo timings are short on purpose: 2 minute gap, 10 minute window.
  await write("sample_valid_dinner.xlsx", guests(12, [3, 4]), ev("EV-01", "Sharma Anniversary Dinner", 14, 2, 10));
  await write("sample_waitlist_demo.xlsx", guests(8, [2]), ev("EV-02", "Chef's Table Evening", 6, 2, 10));
  await write("sample_vips_over_capacity.xlsx", guests(6, [1, 2, 3, 4, 5]), ev("EV-03", "Board Dinner", 3, 2, 10));
  await write("sample_party_over_4.xlsx", guests(6, [1]), ev("EV-04", "Wedding Welcome Dinner", 30, 2, 10));

  await write("bad_capacity.xlsx", guests(5, [1]), ev("EV-91", "Bad Capacity", "asbd" as never, 2, 10));
  await write("bad_missing_sheet.xlsx", guests(5, [1]), null);
  await write("bad_empty_guests.xlsx", [GH], ev("EV-93", "Empty Guest List", 10, 2, 10));
  const dup = guests(4, [1]);
  dup[2][2] = dup[1][2]; // duplicate email
  dup[4][0] = dup[3][0]; // duplicate guest_id
  await write("bad_duplicate_emails.xlsx", dup, ev("EV-94", "Duplicates", 10, 2, 10));
  const many = guests(4, []);
  many[1][3] = "Maybe";
  many[2][2] = "not-an-email";
  many[3][1] = null;
  await write("bad_many_errors.xlsx", many, [EH, ["EV 95", "", 0, "host@basilbrass.example", "soon", -5]]);
}
main();
