import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { gotoNew, openEvent, openThread } from "../e2e/helpers";
import { eventFile, hostAddress, id } from "./prod";

// End to end against the live deployment, on a throwaway event that is deleted afterwards.
test.describe.configure({ mode: "serial" });
// Stamped like every other id, so global teardown removes them even if afterAll does not run.
const EV = id("SMOKE");
const BAD = id("SMOKEBAD");

test.describe("deployed app", () => {
  test.afterAll(async ({ request }) => {
    await request.delete(`/api/events/${EV}`);
    await request.delete(`/api/events/${BAD}`);
  });

  test("the dashboard loads with its navigation and no accessibility violations", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link")).toHaveCount(3);
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  test("the test-only clock route is switched off", async ({ request }) => {
    const res = await request.post("/api/test/advance", { data: { eventId: EV, minutes: 1 } });
    expect(res.status()).toBe(404);
  });

  test("uploading an event starts it and every guest gets an invitation", async ({ page, request }) => {
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", await eventFile({ id: EV, name: "Smoke Test Dinner", capacity: 8, guests: 4, vips: [2], gap: 60, window: 120 }));
    await expect(page.getByText(`Started ${EV}.`)).toBeVisible();
    const state = await (await request.get("/api/state")).json();
    const inv = state.messages.filter((m: { event_id: string; kind: string }) => m.event_id === EV && m.kind === "invitation");
    expect(inv).toHaveLength(4);
    for (const m of inv) expect(m.subject.startsWith(`[${EV}]`)).toBe(true);
  });

  test("a guest replies in the event's Mail and the reply is read", async ({ page }) => {
    await openThread(page, EV, "G001");
    await page.getByRole("textbox").fill("Yes, I will come, +1");
    await page.getByRole("button", { name: "Send reply as guest" }).click();
    await expect(page.locator(".msg.in").filter({ hasText: "Yes, I will come, +1" })).toBeVisible();
    await expect(page.locator(".msg.in .reading code").first()).toHaveText("yes");
  });

  test("the seat map seats the guest and the VIP reply goes to the head of the table", async ({ page }) => {
    await openThread(page, EV, "G002");
    await page.getByRole("textbox").fill("Yes, attending");
    await page.getByRole("button", { name: "Send reply as guest" }).click();
    await expect(page.locator(".msg.in").filter({ hasText: "Yes, attending" })).toBeVisible();
    await openEvent(page, EV);
    await expect(page.locator("svg.map [data-seat]")).toHaveCount(8);
    await expect(page.locator(".count b")).toHaveText("3");
    await expect(page.locator('svg.map [data-seat="1"]')).toHaveAttribute("aria-label", "G002 Bhavna Shah, VIP, seat 1");
    await expect(page.locator('svg.map [data-guest="G001"]')).toHaveCount(2);
    await page.getByRole("button", { name: "G001 Aarav Mehta, seat 2" }).click();
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toBeVisible();
  });

  test("a broken file is rejected on screen and sends nothing to guests", async ({ page, request }) => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Guests").addRows([["guest_id", "name", "email", "vip"], ["G001", "Asha Rao", "asha@example.com", "No"]]);
    wb.addWorksheet("Event").addRows([["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"], [BAD, "Broken", "lots", hostAddress(BAD), 5, 30]]);
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", { name: `${BAD}.xlsx`, mimeType: "application/octet-stream", buffer: Buffer.from(await wb.xlsx.writeBuffer()) });
    await expect(page.locator(".errbox")).toContainText("This file was rejected. Nothing was sent to guests.");
    await expect(page.locator(".errbox")).toContainText('venue_capacity (Event, row 2): got "lots"');
    const state = await (await request.get("/api/state")).json();
    expect(state.messages.filter((m: { event_id: string; guest_id: string | null }) => m.event_id === BAD && m.guest_id !== null)).toEqual([]);
    expect(state.events.find((e: { event: { event_id: string } }) => e.event.event_id === BAD)).toBeUndefined();
  });
});
