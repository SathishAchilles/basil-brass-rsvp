import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseAndValidate } from "@/lib/core/readWorkbook";

const load = (f: string) => fs.readFileSync(path.join(process.cwd(), "public", "samples", f));

describe("shipped sample files", () => {
  it.each(["sample_valid_dinner.xlsx", "sample_waitlist_demo.xlsx", "sample_vips_over_capacity.xlsx", "sample_party_over_4.xlsx", "sample_large_hall.xlsx"])("%s is valid", async (f) => {
    const r = await parseAndValidate(load(f));
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });
  it("large hall sample: 110 unique guests, 8 VIPs, capacity 120", async () => {
    const r = await parseAndValidate(load("sample_large_hall.xlsx"));
    expect(r.ok).toBe(true);
    expect(r.event?.venue_capacity).toBe(120);
    expect(r.guests).toHaveLength(110);
    expect(r.guests!.filter((g) => g.vip)).toHaveLength(8);
    expect(new Set(r.guests!.map((g) => g.email)).size).toBe(110);
  });
  it("vips-over-capacity sample warns", async () => {
    const r = await parseAndValidate(load("sample_vips_over_capacity.xlsx"));
    expect(r.warnings.join()).toMatch(/VIPs alone exceed/);
  });
  it("bad_capacity gives the exact example error", async () => {
    const r = await parseAndValidate(load("bad_capacity.xlsx"));
    expect(r.errors).toEqual(['Invalid field found: venue_capacity (Event, row 2): got "asbd", expected a whole number of 1 or more']);
    expect(r.hostEmail).toBe("host@basilbrass.example");
  });
  it("bad_missing_sheet", async () => {
    expect((await parseAndValidate(load("bad_missing_sheet.xlsx"))).errors[0]).toMatch(/"Event" sheet is missing/);
  });
  it("bad_empty_guests", async () => {
    expect((await parseAndValidate(load("bad_empty_guests.xlsx"))).errors[0]).toMatch(/no guest rows/);
  });
  it("bad_duplicate_emails", async () => {
    const r = await parseAndValidate(load("bad_duplicate_emails.xlsx"));
    expect(r.errors.some((e) => e.includes("email (Guests"))).toBe(true);
    expect(r.errors.some((e) => e.includes("guest_id (Guests"))).toBe(true);
  });
  it("bad_many_errors reports everything and never sends", async () => {
    const r = await parseAndValidate(load("bad_many_errors.xlsx"));
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBeGreaterThanOrEqual(8);
    console.log(r.errors.join("\n"));
  });
});
