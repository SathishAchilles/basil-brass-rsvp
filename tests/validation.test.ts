import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { parseAndValidate } from "@/lib/core/readWorkbook";
import { makeXlsx, GOOD_EVENT, GOOD_GUESTS, type Row } from "./helpers";

const ev = (over: Record<number, string | number | null>): Row[] => {
  const row: Row = [...GOOD_EVENT[1]];
  for (const [i, v] of Object.entries(over)) row[Number(i)] = v;
  return [GOOD_EVENT[0], row];
};
const gs = (...rows: Row[]): Row[] => [GOOD_GUESTS[0], ...rows];

describe("file level", () => {
  it("[R01] accepts a good file", async () => {
    const r = await parseAndValidate(await makeXlsx());
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.guests).toHaveLength(3);
    expect(r.guests![2].vip).toBe(true);
    expect(r.event!.venue_capacity).toBe(10);
  });
  it("[R01] empty file", async () => {
    const r = await parseAndValidate(Buffer.alloc(0));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/empty/);
  });
  it("[R01] not xlsx", async () => {
    const r = await parseAndValidate(Buffer.from("name,email\nA,a@b.com"));
    expect(r.errors[0]).toMatch(/not an \.xlsx/);
  });
  it("[R01] corrupt zip", async () => {
    const r = await parseAndValidate(Buffer.from("PK\u0003\u0004garbagegarbage"));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/corrupt|could not be read/);
  });
  it("[R01] missing Guests sheet", async () => {
    const r = await parseAndValidate(await makeXlsx({ guests: null }));
    expect(r.errors.some((e) => e.includes('"Guests" sheet is missing'))).toBe(true);
    expect(r.ok).toBe(false);
  });
  it("[R01] missing Event sheet", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: null }));
    expect(r.errors.some((e) => e.includes('"Event" sheet is missing'))).toBe(true);
  });
  it("[R01] both sheets missing reports both", async () => {
    const r = await parseAndValidate(await makeXlsx({ guests: null, event: null }));
    expect(r.errors).toHaveLength(2);
  });
  it("[R01] sheet names are matched ignoring case", async () => {
    const r = await parseAndValidate(await makeXlsx({ guestsName: "guests", eventName: " EVENT " }));
    expect(r.ok).toBe(true);
  });
  it("[R01] formula error cells (#REF!)", async () => {
    const wb = new ExcelJS.Workbook();
    const g = wb.addWorksheet("Guests");
    GOOD_GUESTS.forEach((r) => g.addRow(r));
    g.getCell("C3").value = { formula: "#REF!", result: { error: "#REF!" } } as never;
    const e = wb.addWorksheet("Event");
    GOOD_EVENT.forEach((r) => e.addRow(r));
    const r = await parseAndValidate(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(r.errors).toContain(
      'Invalid field found: email (Guests, row 3): got "#REF!", expected a valid email address',
    );
  });
});

describe("headers", () => {
  it("[R01] matches ignoring case and spaces", async () => {
    const r = await parseAndValidate(
      await makeXlsx({
        guests: [
          ["Guest ID", " NAME ", "Email", "VIP"],
          ["G1", "A", "a@x.com", "yes"],
        ],
      }),
    );
    expect(r.errors).toEqual([]);
  });
  it("[R01] missing header", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ guests: [["guest_id", "name", "vip"], ["G1", "A", "No"]] }),
    );
    expect(r.errors).toContain(
      'Invalid field found: email (Guests, row 1): got "<missing>", expected a header named email',
    );
  });
  it("[R01] misspelt header counts as missing", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ guests: [["guest_id", "name", "emial", "vip"], ["G1", "A", "a@x.com", "No"]] }),
    );
    expect(r.errors.some((e) => e.includes("email (Guests, row 1)"))).toBe(true);
  });
  it("[R01] duplicated header", async () => {
    const r = await parseAndValidate(
      await makeXlsx({
        guests: [
          ["guest_id", "name", "email", "email", "vip"],
          ["G1", "A", "a@x.com", "a@x.com", "No"],
        ],
      }),
    );
    expect(r.errors.some((e) => e.includes("<duplicated>"))).toBe(true);
  });
  it("[R01] extra columns are a warning, not an error", async () => {
    const r = await parseAndValidate(
      await makeXlsx({
        guests: [
          ["guest_id", "name", "email", "vip", "notes"],
          ["G1", "A", "a@x.com", "No", "hi"],
        ],
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.warnings.join()).toMatch(/notes/);
  });
});

describe("Event sheet", () => {
  it("[R01] exact example error format", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 2: "asbd" }) }));
    expect(r.errors).toEqual([
      'Invalid field found: venue_capacity (Event, row 2): got "asbd", expected a whole number of 1 or more',
    ]);
  });
  it("[R01] venue_capacity rejects blank/decimal/zero/negative/text", async () => {
    for (const v of [null, 10.5, 0, -4, "lots"]) {
      const r = await parseAndValidate(await makeXlsx({ event: ev({ 2: v }) }));
      expect(r.errors.some((e) => e.startsWith("Invalid field found: venue_capacity (Event, row 2)"))).toBe(true);
      expect(r.ok).toBe(false);
    }
  });
  it("[R01] gap and window reject blank/text/zero/negative/decimal", async () => {
    for (const [idx, col] of [
      [4, "reminder_gap_minutes"],
      [5, "rsvp_window_minutes"],
    ] as const) {
      for (const v of [null, "abc", 0, -1, 2.5]) {
        const r = await parseAndValidate(await makeXlsx({ event: ev({ [idx]: v }) }));
        expect(r.errors.some((e) => e.startsWith(`Invalid field found: ${col} (Event, row 2)`))).toBe(true);
      }
    }
  });
  it("[R01] blank event_id / event_name", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 0: null, 1: null }) }));
    expect(r.errors.some((e) => e.includes("event_id (Event"))).toBe(true);
    expect(r.errors.some((e) => e.includes("event_name (Event"))).toBe(true);
  });
  it("[R01] event_id with spaces", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 0: "EV 01" }) }));
    expect(r.errors.find((e) => e.includes("event_id"))).toMatch(/event_id \(Event, row 2\): got "EV 01"/);
  });
  it("[R01] invalid host_email", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 3: "not-an-email" }) }));
    expect(r.errors[0]).toMatch(/host_email \(Event, row 2\): got "not-an-email"/);
    expect(r.hostEmail).toBeUndefined();
  });
  it("[R01] blank host_email", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 3: null }) }));
    expect(r.errors[0]).toMatch(/host_email/);
  });
  it("[R01] host email survives other errors so the host can be told", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 2: "x" }) }));
    expect(r.hostEmail).toBe("host@example.com");
    expect(r.eventIdGuess).toBe("EV-01");
  });
  it("[R01] no data row", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: [GOOD_EVENT[0]] }));
    expect(r.errors[0]).toMatch(/no data row/);
  });
  it("[R01] more than one data row", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: [GOOD_EVENT[0], GOOD_EVENT[1], GOOD_EVENT[1]] }));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/exactly one data row/);
  });
  it("[R01] re-upload of an existing event_id", async () => {
    const r = await parseAndValidate(await makeXlsx(), { existingEventIds: new Set(["EV-01"]) });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/already in use/);
  });
});

describe("Guests sheet", () => {
  it("[R01] no rows", async () => {
    const r = await parseAndValidate(await makeXlsx({ guests: [GOOD_GUESTS[0]] }));
    expect(r.errors[0]).toMatch(/no guest rows/);
  });
  it("[R01] blank & duplicate guest_id", async () => {
    const r = await parseAndValidate(
      await makeXlsx({
        guests: gs([null, "A", "a@x.com", "No"], ["G1", "B", "b@x.com", "No"], ["G1", "C", "c@x.com", "No"]),
      }),
    );
    expect(r.errors).toContain(
      'Invalid field found: guest_id (Guests, row 2): got "", expected a unique, non-empty guest id',
    );
    expect(r.errors.some((e) => e.includes("guest_id (Guests, row 4)") && e.includes("already used in row 3"))).toBe(
      true,
    );
  });
  it("[R01] blank name", async () => {
    const r = await parseAndValidate(await makeXlsx({ guests: gs(["G1", null, "a@x.com", "No"]) }));
    expect(r.errors).toContain('Invalid field found: name (Guests, row 2): got "", expected a non-empty name');
  });
  it("[R01] blank and malformed email", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ guests: gs(["G1", "A", null, "No"], ["G2", "B", "bad@", "No"], ["G3", "C", "no at.com", "No"]) }),
    );
    expect(r.errors).toHaveLength(3);
  });
  it("[R01] duplicate emails across guests (case-insensitive)", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ guests: gs(["G1", "A", "a@x.com", "No"], ["G2", "B", "A@X.com", "No"]) }),
    );
    expect(r.errors[0]).toMatch(/email \(Guests, row 3\).*already used in row 2/);
  });
  it("[R01] vip must be Yes/No, blank is an error", async () => {
    const r = await parseAndValidate(
      await makeXlsx({
        guests: gs(["G1", "A", "a@x.com", "Maybe"], ["G2", "B", "b@x.com", null], ["G3", "C", "c@x.com", "YES"]),
      }),
    );
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toBe('Invalid field found: vip (Guests, row 2): got "Maybe", expected Yes or No');
  });
  it("[R01] collects ALL errors together", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ event: ev({ 2: "asbd", 4: 0 }), guests: gs(["G1", null, "bad", "x"]) }),
    );
    expect(r.errors.length).toBeGreaterThanOrEqual(5);
  });
  it("[R01] blank rows are skipped but row numbers stay true", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ guests: [GOOD_GUESTS[0], [null, null, null, null], ["G1", "A", "bad", "No"]] }),
    );
    expect(r.errors[0]).toContain("(Guests, row 3)");
  });
});

describe("warnings that still run", () => {
  it("window shorter than gap", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 4: 10, 5: 5 }) }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join()).toMatch(/no reminders will go out/);
  });
  it("fewer than two gaps fit", async () => {
    const r = await parseAndValidate(await makeXlsx({ event: ev({ 4: 10, 5: 15 }) }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join()).toMatch(/only one reminder/);
  });
  it("VIPs alone exceed capacity", async () => {
    const r = await parseAndValidate(
      await makeXlsx({ event: ev({ 2: 1 }), guests: gs(["G1", "A", "a@x.com", "Yes"], ["G2", "B", "b@x.com", "Yes"]) }),
    );
    expect(r.ok).toBe(true);
    expect(r.warnings.join()).toMatch(/VIPs alone exceed/);
  });
});
