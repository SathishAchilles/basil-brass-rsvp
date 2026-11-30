import type {
  EventInfo,
  GuestRow,
  RawCell,
  RawSheet,
  RawWorkbook,
  ValidationResult,
} from "./types";

/** The RSVP window must close within two hours of the upload. */
export const MAX_WINDOW_MINUTES = 120;

const GUEST_COLS = ["guest_id", "name", "email", "vip"] as const;
const EVENT_COLS = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
] as const;

export const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;

/** Header matching ignores case, spaces and underscores. */
export function normHeader(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[\s_]+/g, "");
}

function norm(s: string) {
  return normHeader(s);
}

export function cellText(c: RawCell | undefined): string {
  if (!c || c.value === null || c.value === undefined) return "";
  return String(c.value).trim();
}

function isBlank(c: RawCell | undefined) {
  return !c || (c.value === null && !c.error) || (!c.error && cellText(c) === "");
}

function show(c: RawCell | undefined): string {
  if (!c) return "";
  if (c.error) return c.error;
  return cellText(c);
}

const err = (col: string, sheet: string, row: number, got: string, expected: string) =>
  `Invalid field found: ${col} (${sheet}, row ${row}): got "${got}", expected ${expected}`;

/** Parse a whole-number-of-1-or-more cell. Returns null when invalid. */
export function parsePositiveInt(c: RawCell | undefined): number | null {
  if (!c || c.error) return null;
  const v = c.value;
  if (typeof v === "number") {
    return Number.isInteger(v) && v >= 1 ? v : null;
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (/^\d+$/.test(t)) {
      const n = Number(t);
      return n >= 1 ? n : null;
    }
  }
  return null;
}

interface MappedSheet {
  sheet: RawSheet;
  colIndex: Record<string, number>;
  dataRows: { rowNumber: number; cells: RawCell[] }[];
}

function findSheet(wb: RawWorkbook, name: string): RawSheet | undefined {
  return wb.sheets.find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
}

function mapSheet(
  sheet: RawSheet,
  required: readonly string[],
  errors: string[],
  warnings: string[],
): MappedSheet | null {
  const headerRow = sheet.rows[0] ?? [];
  const found: Record<string, number[]> = {};
  const extras: string[] = [];
  headerRow.forEach((cell, i) => {
    if (isBlank(cell)) return;
    const n = norm(cellText(cell));
    const match = required.find((r) => norm(r) === n);
    if (match) (found[match] ||= []).push(i);
    else extras.push(cellText(cell));
  });

  let headerOk = true;
  for (const col of required) {
    const hits = found[col] ?? [];
    if (hits.length === 0) {
      errors.push(
        `Invalid field found: ${col} (${sheet.name}, row 1): got "<missing>", expected a header named ${col}`,
      );
      headerOk = false;
    } else if (hits.length > 1) {
      errors.push(
        `Invalid field found: ${col} (${sheet.name}, row 1): got "<duplicated>", expected the header ${col} to appear only once`,
      );
      headerOk = false;
    }
  }
  if (extras.length) {
    warnings.push(
      `Warning: extra column(s) ignored in ${sheet.name}: ${extras.map((e) => `"${e}"`).join(", ")}`,
    );
  }
  if (!headerOk) return null;

  const colIndex: Record<string, number> = {};
  for (const col of required) colIndex[col] = found[col][0];

  const dataRows: MappedSheet["dataRows"] = [];
  for (let r = 1; r < sheet.rows.length; r++) {
    const cells = sheet.rows[r] ?? [];
    // Skip rows that are completely empty (but never skip rows with an error cell).
    if (cells.every((c) => isBlank(c))) continue;
    dataRows.push({ rowNumber: r + 1, cells });
  }
  return { sheet, colIndex, dataRows };
}

export interface ValidateContext {
  /** Event ids that already exist (a re-upload of a running event is an error). */
  existingEventIds?: Set<string>;
}

export function validateWorkbook(raw: RawWorkbook, ctx: ValidateContext = {}): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const guestSheet = findSheet(raw, "Guests");
  const eventSheet = findSheet(raw, "Event");
  if (!guestSheet)
    errors.push(`Invalid file: the "Guests" sheet is missing (found sheets: ${sheetList(raw)})`);
  if (!eventSheet)
    errors.push(`Invalid file: the "Event" sheet is missing (found sheets: ${sheetList(raw)})`);

  let hostEmail: string | undefined;
  let eventIdGuess: string | undefined;
  let event: EventInfo | undefined;
  let guests: GuestRow[] | undefined;

  // ---------------- Event sheet ----------------
  if (eventSheet) {
    const m = mapSheet(eventSheet, EVENT_COLS, errors, warnings);
    if (m) {
      const ci = m.colIndex;
      if (m.dataRows.length === 0) {
        errors.push(`Invalid file: the "Event" sheet has no data row (expected exactly one row under the headers)`);
      } else {
        if (m.dataRows.length > 1) {
          const extra = m.dataRows.slice(1).map((r) => r.rowNumber);
          errors.push(
            `Invalid field found: event_id (Event, row ${extra[0]}): got "<extra row>", expected exactly one data row in the Event sheet (extra rows: ${extra.join(", ")})`,
          );
        }
        const { rowNumber: rn, cells } = m.dataRows[0];
        const get = (col: string) => cells[ci[col]];
        let ok = true;

        // host_email first, so we know whether we can email the host.
        const he = get("host_email");
        if (he?.error) {
          errors.push(err("host_email", "Event", rn, he.error, "a valid email address"));
          ok = false;
        } else if (isBlank(he)) {
          errors.push(err("host_email", "Event", rn, "", "a valid email address"));
          ok = false;
        } else if (!EMAIL_RE.test(cellText(he))) {
          errors.push(err("host_email", "Event", rn, cellText(he), "a valid email address"));
          ok = false;
        } else {
          hostEmail = cellText(he);
        }

        const eid = get("event_id");
        let eventId = "";
        if (eid?.error) {
          errors.push(err("event_id", "Event", rn, eid.error, "a non-empty event id without spaces, e.g. EV-01"));
          ok = false;
        } else if (isBlank(eid)) {
          errors.push(err("event_id", "Event", rn, "", "a non-empty event id without spaces, e.g. EV-01"));
          ok = false;
        } else {
          eventId = cellText(eid);
          eventIdGuess = eventId;
          if (/\s/.test(eventId)) {
            errors.push(err("event_id", "Event", rn, eventId, "an event id without spaces, e.g. EV-01"));
            ok = false;
          } else if (ctx.existingEventIds?.has(eventId)) {
            errors.push(
              err("event_id", "Event", rn, eventId, "an event id that is not already in use (delete the existing event first to re-run it)"),
            );
            ok = false;
          }
        }

        const en = get("event_name");
        if (en?.error) {
          errors.push(err("event_name", "Event", rn, en.error, "a non-empty event name"));
          ok = false;
        } else if (isBlank(en)) {
          errors.push(err("event_name", "Event", rn, "", "a non-empty event name"));
          ok = false;
        }

        const nums: Record<string, number | null> = {};
        for (const col of ["venue_capacity", "reminder_gap_minutes", "rsvp_window_minutes"]) {
          const c = get(col);
          const n = parsePositiveInt(c);
          nums[col] = n;
          if (n === null) {
            errors.push(err(col, "Event", rn, show(c), "a whole number of 1 or more"));
            ok = false;
          }
        }
        // The owner expects the final headcount within two hours of the upload.
        if (nums.rsvp_window_minutes !== null && nums.rsvp_window_minutes > MAX_WINDOW_MINUTES) {
          errors.push(
            err("rsvp_window_minutes", "Event", rn, show(get("rsvp_window_minutes")),
              `a whole number from 1 to ${MAX_WINDOW_MINUTES} (the final headcount is due within two hours of upload)`),
          );
          ok = false;
        }

        if (ok && m.dataRows.length === 1) {
          event = {
            event_id: eventId,
            event_name: cellText(en),
            venue_capacity: nums.venue_capacity!,
            host_email: hostEmail!,
            reminder_gap_minutes: nums.reminder_gap_minutes!,
            rsvp_window_minutes: nums.rsvp_window_minutes!,
          };
          const gap = event.reminder_gap_minutes;
          const win = event.rsvp_window_minutes;
          if (win <= gap) {
            warnings.push(
              `Warning: rsvp_window_minutes (${win}) is not longer than reminder_gap_minutes (${gap}), so no reminders will go out.`,
            );
          } else if (win <= 2 * gap) {
            warnings.push(
              `Warning: fewer than two reminder gaps fit inside the window (${win} min window, ${gap} min gap), so only one reminder will go out.`,
            );
          }
        }
      }
    }
  }

  // ---------------- Guests sheet ----------------
  if (guestSheet) {
    const m = mapSheet(guestSheet, GUEST_COLS, errors, warnings);
    if (m) {
      const ci = m.colIndex;
      if (m.dataRows.length === 0) {
        errors.push(`Invalid file: the "Guests" sheet has no guest rows`);
      } else {
        const rows: GuestRow[] = [];
        const seenIds = new Map<string, number>();
        const seenEmails = new Map<string, number>();
        let ok = true;
        for (const { rowNumber: rn, cells } of m.dataRows) {
          const g = (col: string) => cells[ci[col]];
          let rowOk = true;

          const idc = g("guest_id");
          const id = cellText(idc);
          if (idc?.error) {
            errors.push(err("guest_id", "Guests", rn, idc.error, "a unique, non-empty guest id"));
            rowOk = false;
          } else if (id === "") {
            errors.push(err("guest_id", "Guests", rn, "", "a unique, non-empty guest id"));
            rowOk = false;
          } else if (seenIds.has(id)) {
            errors.push(
              err("guest_id", "Guests", rn, id, `a unique guest id (already used in row ${seenIds.get(id)})`),
            );
            rowOk = false;
          } else seenIds.set(id, rn);

          const nc = g("name");
          if (nc?.error) {
            errors.push(err("name", "Guests", rn, nc.error, "a non-empty name"));
            rowOk = false;
          } else if (isBlank(nc)) {
            errors.push(err("name", "Guests", rn, "", "a non-empty name"));
            rowOk = false;
          }

          const ec = g("email");
          const email = cellText(ec);
          if (ec?.error) {
            errors.push(err("email", "Guests", rn, ec.error, "a valid email address"));
            rowOk = false;
          } else if (email === "") {
            errors.push(err("email", "Guests", rn, "", "a valid email address"));
            rowOk = false;
          } else if (!EMAIL_RE.test(email)) {
            errors.push(err("email", "Guests", rn, email, "a valid email address"));
            rowOk = false;
          } else {
            const key = email.toLowerCase();
            if (seenEmails.has(key)) {
              errors.push(
                err("email", "Guests", rn, email, `an email address not used by another guest (already used in row ${seenEmails.get(key)})`),
              );
              rowOk = false;
            } else seenEmails.set(key, rn);
          }

          const vc = g("vip");
          const v = cellText(vc).toLowerCase();
          if (vc?.error) {
            errors.push(err("vip", "Guests", rn, vc.error, "Yes or No"));
            rowOk = false;
          } else if (v !== "yes" && v !== "no") {
            errors.push(err("vip", "Guests", rn, cellText(vc), "Yes or No"));
            rowOk = false;
          }

          if (rowOk) {
            rows.push({ guest_id: id, name: cellText(nc), email, vip: v === "yes" });
          } else ok = false;
        }
        if (ok) guests = rows;
      }
    }
  }

  if (event && guests) {
    const vipCount = guests.filter((g) => g.vip).length;
    if (vipCount > event.venue_capacity) {
      warnings.push(
        `Warning: ${vipCount} VIPs alone exceed the venue capacity of ${event.venue_capacity}. The host will be alerted and some VIPs will be waitlisted.`,
      );
    }
  }

  const ok = errors.length === 0 && !!event && !!guests;
  return { ok, errors, warnings, event: ok ? event : undefined, guests: ok ? guests : undefined, hostEmail, eventIdGuess };
}

function sheetList(wb: RawWorkbook): string {
  return wb.sheets.length ? wb.sheets.map((s) => `"${s.name}"`).join(", ") : "none";
}
