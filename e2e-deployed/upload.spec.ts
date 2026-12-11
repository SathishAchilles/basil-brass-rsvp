import { test, expect, type Page } from "@playwright/test";
import { gotoNew, openTab } from "../e2e/helpers";
import { eventFile, getState, guestAddress, hostAddress, id, msgsOf } from "./prod";

// Upload on production: the drop zone, a valid file, warnings, every class of rejection, the
// window limit, a duplicate event id, and the Uploads log. Bad files are built in memory with a
// stamped event id so cleanup can remove their log rows (the shipped bad_* samples use fixed ids).
test.describe.configure({ mode: "serial" });
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type Rows = (string | number | null)[][];
async function workbook(sheets: Record<string, Rows>, name: string) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  for (const [s, rows] of Object.entries(sheets)) wb.addWorksheet(s).addRows(rows);
  return { name, mimeType: XLSX, buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
}
const EVENT_HEAD = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
const GUEST_HEAD = ["guest_id", "name", "email", "vip"];
const eventRow = (eid: string, over: Partial<Record<(typeof EVENT_HEAD)[number], string | number>> = {}) =>
  EVENT_HEAD.map((h) => (h in over ? over[h]! : ({ event_id: eid, event_name: "Upload Test", venue_capacity: 10, host_email: hostAddress(eid), reminder_gap_minutes: 60, rsvp_window_minutes: 120 } as Record<string, string | number>)[h]));

async function expectRejected(page: Page, file: Awaited<ReturnType<typeof workbook>>, ...lines: (string | RegExp)[]) {
  await gotoNew(page);
  await page.setInputFiles("input[type=file]", file);
  const err = page.locator(".errbox");
  await expect(err).toContainText("This file was rejected. Nothing was sent to guests.");
  for (const l of lines) await expect(err).toContainText(l);
  await expect(page.locator("h1.pagetitle")).toHaveText("New event"); // stays put to fix and retry
}

async function noGuestMail(request: import("@playwright/test").APIRequestContext, eid: string) {
  const s = await getState(request);
  expect(s.events.some((e) => e.event.event_id === eid), `${eid} must not start`).toBe(false);
  expect(msgsOf(s, eid).filter((m) => m.guest_id !== null)).toEqual([]);
}

test.describe("upload", () => {
  test("the drop zone opens the file picker by click and by keyboard", async ({ page }) => {
    await gotoNew(page);
    const drop = page.getByRole("button", { name: /Drop the .xlsx here/ });
    let chooser = page.waitForEvent("filechooser");
    await drop.click();
    expect((await chooser).isMultiple()).toBe(false);
    chooser = page.waitForEvent("filechooser");
    await drop.focus();
    await page.keyboard.press("Enter");
    expect(await chooser).toBeTruthy();
  });

  test("[R02][R10] a valid file chosen in the file picker starts the event, and each guest gets one invitation asking all three questions", async ({ page, request }) => {
    const EV = id("UP");
    await gotoNew(page);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /Drop the .xlsx here/ }).click();
    await (await chooser).setFiles(await eventFile({ id: EV, name: "Upload Dinner", capacity: 12, guests: 5, vips: [3], gap: 60, window: 120 }));
    await expect(page).toHaveURL(new RegExp(`#/event/${EV}/seating$`));
    await expect(page.getByRole("status").filter({ hasText: `Started ${EV}.` })).toContainText("Invitations are going out to 5 guests.");
    const s = await getState(request);
    const inv = msgsOf(s, EV).filter((m) => m.kind === "invitation");
    expect(inv.map((m) => m.guest_id).sort()).toEqual(["G001", "G002", "G003", "G004", "G005"]);
    for (const m of inv) {
      expect(m.to_addr, "each invitation is addressed as in the sheet").toBe(guestAddress(EV, m.guest_id!));
      // [R02] it asks all three things: coming? bringing anyone (how many)? dietary needs?
      expect(m.body, `${m.guest_id} asks if they are coming`).toMatch(/Are you coming\?/);
      expect(m.body, `${m.guest_id} asks about plus-ones`).toMatch(/bringing anyone\?.*how many/is);
      expect(m.body, `${m.guest_id} asks about dietary needs`).toMatch(/dietary requirements/i);
      expect(m.subject.startsWith(`[${EV}]`)).toBe(true);
    }
    expect(inv.find((m) => m.guest_id === "G003")!.subject).toBe(`[${EV}] A personal invitation to Upload Dinner`); // the VIP
    expect(inv.find((m) => m.guest_id === "G001")!.subject).toBe(`[${EV}] You're invited: Upload Dinner`);
    await openTab(page, "Uploads");
    await expect(page.getByRole("region", { name: `${EV}.xlsx` })).toContainText("Started");
  });

  test("the same event id again is rejected while the first event exists", async ({ page, request }) => {
    const EV = id("UP");
    await expectRejected(page, await eventFile({ id: EV, name: "Upload Dinner", capacity: 12, guests: 2, gap: 60, window: 120 }), "an event id that is not already in use");
    expect(msgsOf(await getState(request), EV).filter((m) => m.kind === "invitation")).toHaveLength(5); // unchanged
  });

  test("a window no longer than the gap starts with a warning that no reminders will go out", async ({ page }) => {
    const EV = id("WARN0");
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", await eventFile({ id: EV, name: "No Reminders", capacity: 4, guests: 1, gap: 60, window: 60 }));
    const flash = page.getByRole("status").filter({ hasText: `Started ${EV}.` });
    await expect(flash.locator(".warnbox")).toContainText("so no reminders will go out");
    const p = page.getByRole("list", { name: "Progress" });
    await expect(p.getByRole("listitem").filter({ hasText: "Reminder 1" })).toContainText("Would land after the close: not sent");
    await expect(p.getByRole("listitem").filter({ hasText: "Reminder 2" })).toContainText("Would land after the close: not sent");
  });

  test("a window under two gaps starts with a warning that only one reminder will go out", async ({ page }) => {
    const EV = id("WARN1");
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", await eventFile({ id: EV, name: "One Reminder", capacity: 4, guests: 1, gap: 50, window: 100 }));
    await expect(page.getByRole("status").filter({ hasText: `Started ${EV}.` }).locator(".warnbox")).toContainText("only one reminder will go out");
  });

  test("[R03] an RSVP window of 121 minutes is rejected; 120 is accepted", async ({ page, request }) => {
    const EV = id("WIN");
    await expectRejected(page, await eventFile({ id: EV, name: "Long Window", capacity: 4, guests: 1, window: 121 }), 'rsvp_window_minutes (Event, row 2): got "121"');
    await noGuestMail(request, EV);
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", await eventFile({ id: EV, name: "Long Window", capacity: 4, guests: 1, window: 120 }));
    await expect(page.getByText(`Started ${EV}.`)).toBeVisible();
  });

  test("[R01] a non-number capacity is rejected and the host gets a File rejected email naming the error", async ({ page, request }) => {
    const EV = id("BADCAP");
    await expectRejected(page, await workbook({ Guests: [GUEST_HEAD, ["G001", "Asha Rao", "asha@example.com", "No"]], Event: [EVENT_HEAD, eventRow(EV, { venue_capacity: "lots" })] }, `${EV}.xlsx`),
      'venue_capacity (Event, row 2): got "lots", expected a whole number of 1 or more', "The host has been emailed.");
    await noGuestMail(request, EV);
    const rejected = msgsOf(await getState(request), EV).filter((m) => m.kind === "file_rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0].to_addr).toBe(hostAddress(EV)); // the host address from the rejected sheet
    expect(rejected[0].subject).toBe(`[${EV}] File rejected`);
    // [R01] the host is told clearly what is wrong: the email names the field, row and value.
    expect(rejected[0].body).toContain('venue_capacity (Event, row 2): got "lots"');
  });

  test("[R01] a guest with no email is rejected by row; the host's email names it and nothing goes to any guest", async ({ page, request }) => {
    const EV = id("NOMAIL");
    await expectRejected(page, await workbook({ Guests: [GUEST_HEAD, ["G001", "Asha Rao", "asha@example.com", "No"], ["G002", "Bina Das", null, "No"]], Event: [EVENT_HEAD, eventRow(EV)] }, `${EV}.xlsx`),
      'email (Guests, row 3): got ""', "The host has been emailed.");
    await noGuestMail(request, EV);
    const rejected = msgsOf(await getState(request), EV).filter((m) => m.kind === "file_rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0].to_addr).toBe(hostAddress(EV));
    expect(rejected[0].body).toContain('email (Guests, row 3): got ""');
  });

  test("[R01] an event with no host email is rejected on screen; with no address to write to, no email goes anywhere", async ({ page, request }) => {
    const EV = id("NOHOST");
    await expectRejected(page, await workbook({ Guests: [GUEST_HEAD, ["G001", "Asha Rao", "asha@example.com", "No"]], Event: [EVENT_HEAD, eventRow(EV, { host_email: "" })] }, `${EV}.xlsx`),
      'host_email (Event, row 2): got ""');
    await noGuestMail(request, EV);
    expect(msgsOf(await getState(request), EV)).toEqual([]);
  });

  test("[R01] zero and negative numbers and a malformed host email are each named", async ({ page, request }) => {
    const EV = id("BADEV");
    await expectRejected(page, await workbook({ Guests: [GUEST_HEAD, ["G001", "Asha Rao", "asha@example.com", "No"]], Event: [EVENT_HEAD, eventRow(EV, { venue_capacity: 0, reminder_gap_minutes: -5, host_email: "not-an-email" })] }, `${EV}.xlsx`),
      'venue_capacity (Event, row 2): got "0"', 'reminder_gap_minutes (Event, row 2): got "-5"', 'host_email (Event, row 2): got "not-an-email"');
    await noGuestMail(request, EV);
    // No valid host address, so nobody can be emailed about it.
    expect(msgsOf(await getState(request), EV).filter((m) => m.kind === "file_rejected")).toEqual([]);
  });

  test("[R01] guest rows: duplicate ids, duplicate emails, a bad email, a blank name and a bad VIP value are each named by row", async ({ page, request }) => {
    const EV = id("BADGU");
    await expectRejected(page, await workbook({
      Guests: [GUEST_HEAD,
        ["G001", "Asha Rao", "asha@example.com", "No"],
        ["G001", "Bina Das", "bina@example.com", "No"],
        ["G003", "Chet Iyer", "asha@example.com", "No"],
        ["G004", "Dia Sen", "dia-at-example", "No"],
        ["G005", null, "eva@example.com", "No"],
        ["G006", "Faiz Ali", "faiz@example.com", "Maybe"]],
      Event: [EVENT_HEAD, eventRow(EV)],
    }, `${EV}.xlsx`),
      /guest_id \(Guests, row 3\)/, /email \(Guests, row 4\)/, 'email (Guests, row 5): got "dia-at-example"', /name \(Guests, row 6\)/, 'vip (Guests, row 7): got "Maybe", expected Yes or No');
    await noGuestMail(request, EV);
  });

  test("[R01] an empty guest list, a missing Guests sheet, and a missing header are rejected", async ({ page, request }) => {
    const E1 = id("NOROWS");
    await expectRejected(page, await workbook({ Guests: [GUEST_HEAD], Event: [EVENT_HEAD, eventRow(E1)] }, `${E1}.xlsx`), 'the "Guests" sheet has no guest rows');
    const E2 = id("NOSHEET");
    await expectRejected(page, await workbook({ Event: [EVENT_HEAD, eventRow(E2)] }, `${E2}.xlsx`), 'the "Guests" sheet is missing');
    const E3 = id("NOHEAD");
    await expectRejected(page, await workbook({ Guests: [["guest_id", "name", "email"], ["G001", "Asha Rao", "asha@example.com"]], Event: [EVENT_HEAD, eventRow(E3)] }, `${E3}.xlsx`), 'vip (Guests, row 1): got "<missing>"');
    for (const e of [E1, E2, E3]) await noGuestMail(request, e);
  });

  test("Uploads lists the rejected files with their errors next to the started ones", async ({ page }) => {
    await page.goto("/#/uploads");
    await expect(page.locator("h1.pagetitle")).toHaveText("Uploads");
    await expect(page.getByRole("region", { name: `${id("BADCAP")}.xlsx` })).toContainText("Rejected");
    await expect(page.getByRole("region", { name: `${id("BADCAP")}.xlsx` })).toContainText("venue_capacity");
    const up = page.getByRole("region", { name: `${id("UP")}.xlsx` });
    await expect(up).toHaveCount(2); // started, then the duplicate rejected
    await expect(up.filter({ hasText: "Started" })).toHaveCount(1);
    await expect(up.filter({ hasText: "Rejected" })).toContainText("not already in use");
  });
});
