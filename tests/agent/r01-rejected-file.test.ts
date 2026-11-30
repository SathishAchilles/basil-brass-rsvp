import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import {
  beforeEachAgent, afterEachAgent, upload, uploadFile, allOutbox, roster, eventRow, HEADER_G, HEADER_E, HOST,
} from "../support/agentHarness";
import { q } from "@/lib/db";
import type { Spec } from "../helpers";

// Case: "If the file is incomplete or doesn't make sense (a missing sheet, an empty guest list,
// a guest with no email, an event with no host email), the host should be told clearly what's
// wrong, and nothing should go out to guests."

async function expectRejected(up: { ok: boolean; errors: string[] }, field: RegExp, hostTold: boolean) {
  expect(up.ok).toBe(false);
  expect(up.errors.join("\n")).toMatch(field);
  const out = await allOutbox();
  expect(out.filter((m) => m.guest_id !== null), "no mail may go to guests").toEqual([]);
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM events`);
  expect(n, "no event may start").toBe(0);
  const hostMail = out.filter((m) => m.to_addr === HOST || m.kind === "file_rejected");
  if (hostTold) {
    expect(hostMail).toHaveLength(1);
    expect(hostMail[0].subject).toMatch(/File rejected$/);
    expect(hostMail[0].body).toMatch(field);
  } else {
    expect(hostMail).toHaveLength(0);
  }
}

const cases: { name: string; spec: Spec; field: RegExp; hostTold: boolean }[] = [
  { name: "missing Guests sheet", spec: { guests: null, event: eventRow() }, field: /"Guests" sheet is missing/, hostTold: true },
  { name: "missing Event sheet", spec: { guests: roster(3), event: null }, field: /"Event" sheet is missing/, hostTold: false },
  { name: "empty guest list", spec: { guests: [HEADER_G], event: eventRow() }, field: /no guest rows/, hostTold: true },
  {
    name: "a guest with no email",
    spec: { guests: [HEADER_G, ["G001", "Asha Rao", "asha@example.com", "No"], ["G002", "Bilal Khan", "", "No"]], event: eventRow() },
    field: /email \(Guests, row 3\)/, hostTold: true,
  },
  {
    name: "an event with no host email",
    spec: { guests: roster(3), event: [HEADER_E, ["EV-01", "Launch Dinner", 10, "", 5, 30]] },
    field: /host_email \(Event, row 2\)/, hostTold: false,
  },
];

describe("R01 rejected file", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  for (const c of cases) {
    it(`[R01] ${c.name}: host told clearly, nothing sent to guests`, async () => {
      await expectRejected(await upload(c.spec), c.field, c.hostTold);
    });
  }

  const samples: [string, RegExp, boolean][] = [
    ["bad_capacity.xlsx", /venue_capacity \(Event, row 2\): got "asbd"/, true],
    ["bad_missing_sheet.xlsx", /"Event" sheet is missing/, false],
    ["bad_empty_guests.xlsx", /no guest rows/, true],
    ["bad_duplicate_emails.xlsx", /email \(Guests/, true],
    ["bad_many_errors.xlsx", /Invalid field found/, true],
  ];
  for (const [file, field, hostTold] of samples) {
    it(`[R01] shipped sample ${file} is rejected with nothing sent to guests`, async () => {
      const up = await uploadFile(path.join(process.cwd(), "public", "samples", file));
      await expectRejected(up, field, hostTold);
    });
  }
});
