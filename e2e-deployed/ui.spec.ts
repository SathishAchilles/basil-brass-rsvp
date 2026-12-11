import { test, expect } from "@playwright/test";
import { gotoNew, openEvent, openSection, openTab } from "../e2e/helpers";
import { id, sendsMail, upload } from "./prod";

// UI and UX on production: navigation, pages, sections, drawers, keyboard, empty and not-found
// states, the scheduler heartbeat, and the delete confirmation. Long windows, so nothing fires.
// Independent tests (default mode): one failure does not skip the rest.
const EV = id("UI");
const DEL = id("DEL");

test.describe("UI / UX", () => {
  test.beforeAll(async ({ request }) => {
    await upload(request, { id: EV, name: "Interface Dinner", capacity: 10, guests: 4, vips: [1], gap: 60, window: 120 });
  });

  test("the home page loads with the sidebar, three main links, New event and the page title", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Basil/);
    await expect(page.getByRole("link", { name: /Basil & Brass/ })).toBeVisible();
    const links = page.getByRole("navigation", { name: "Main" }).getByRole("link");
    await expect(links).toHaveCount(3);
    await expect(links.nth(0)).toHaveText(/Events/);
    await expect(links.nth(1)).toHaveText(/Needs attention/);
    await expect(links.nth(2)).toHaveText(/Uploads/);
    await expect(page.getByRole("button", { name: "New event" }).first()).toBeVisible();
    await expect(page.locator("h1.pagetitle")).toHaveText("Events");
  });

  test("every main page opens from the sidebar and marks itself current", async ({ page }) => {
    await page.goto("/");
    for (const t of ["Needs attention", "Uploads", "Events"] as const) {
      await openTab(page, t);
      await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${t}`) })).toHaveAttribute("aria-current", "page");
    }
    await openTab(page, "New event");
    await expect(page).toHaveURL(/#\/new$/);
  });

  test("the scheduler heartbeat is fresh and was called by pg_cron", async ({ page }) => {
    await page.goto("/");
    const s = page.getByRole("status").filter({ hasText: "Scheduler" });
    await expect(s).toContainText(/Scheduler ran \d+s ago/);
    await expect(s).not.toHaveClass(/stale/);
    await expect(s).toHaveAttribute("title", "Last tick called by pg_cron");
  });

  test("the dashboard never calls /api/tick, on load or while it stays open", async ({ page }) => {
    const ticks: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/tick") ticks.push(r.method());
    });
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await page.waitForTimeout(16_000);
    expect(ticks).toEqual([]);
  });

  test("Events lists the event with its stage, seats and next step, and the row opens it", async ({ page }) => {
    await page.goto("/");
    const row = page.getByRole("list", { name: "All events" }).getByRole("listitem").filter({ hasText: EV });
    await expect(row).toContainText("Interface Dinner");
    await expect(row).toContainText("Collecting replies");
    await expect(row).toContainText(/Next: reminder 1 at \d\d:\d\d/);
    await expect(row).toContainText(/of 10 seats/);
    await row.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`#/event/${EV}/seating$`));
    await expect(page.locator(".evheader h1")).toHaveText("Interface Dinner");
  });

  test("the event page shows the header, close time, progress strip and the four sections", async ({ page }) => {
    await openEvent(page, EV);
    await expect(page.locator(".evheader .idchip")).toHaveText(EV);
    await expect(page.locator(".evheader .when")).toContainText(/Closes \d\d:\d\d · \d+h? ?\d+m/);
    const progress = page.getByRole("list", { name: "Progress" });
    await expect(progress.getByRole("listitem")).toHaveCount(5);
    await expect(progress.getByRole("listitem").filter({ hasText: "Invitations" })).toContainText("Sent to 4 guests");
    await expect(progress.locator('[aria-current="step"]')).toContainText("Reminder 1");
    const sections = page.getByRole("navigation", { name: "Event sections" }).getByRole("link");
    await expect(sections).toHaveCount(4);
    await expect(page.getByRole("navigation", { name: "Your events" }).getByRole("link", { name: /Interface Dinner/ })).toHaveAttribute("aria-current", "page");
  });

  test("Seating: the seat map has one seat per place, a legend, and Not ready while open", async ({ page }) => {
    await openEvent(page, EV);
    await expect(page.locator("svg.map [data-seat]")).toHaveCount(10);
    await expect(page.getByRole("list", { name: "Legend" })).toBeVisible();
    await expect(page.locator(".count b")).toHaveText("0");
    await expect(page.getByText("Not ready: the RSVP window is still open")).toBeVisible();
    await expect(page.getByRole("region", { name: "Not seated" })).toContainText("G001");
  });

  test("Guests: one row per guest, VIP marked, and Thread opens the guest's drawer; Escape closes it", async ({ page }) => {
    await openEvent(page, EV, "guests");
    const rows = page.getByRole("region", { name: "Guests" }).locator("tbody tr");
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({ hasText: "G001" })).toContainText("VIP");
    await expect(rows.filter({ hasText: "G002" })).toContainText("NO REPLY YET");
    await rows.filter({ hasText: "G002" }).getByRole("button", { name: "Thread" }).click();
    await expect(page).toHaveURL(new RegExp(`#/event/${EV}/seating$`));
    const h = page.getByRole("heading", { name: /· G002$/ });
    await expect(h).toBeVisible();
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(h).toHaveCount(0);
  });

  test("Mail: a thread per guest plus the Host inbox; the VIP gets the personal invitation", async ({ page }) => {
    await openEvent(page, EV, "mail");
    const threads = page.locator('nav[aria-label="Threads"] button');
    await expect(threads).toHaveCount(5);
    await expect(page.getByRole("button", { name: /Host inbox/ })).toBeVisible();
    await threads.filter({ hasText: /^\s*G001/ }).click();
    await expect(page.locator(".msg .subj").first()).toHaveText(`[${EV}] A personal invitation to Interface Dinner`);
    await threads.filter({ hasText: /^\s*G002/ }).click();
    await expect(page.locator(".msg .subj").first()).toHaveText(`[${EV}] You're invited: Interface Dinner`);
    // Stored-only deployments mark mail "not delivered"; a deployment that sends marks it "sent".
    await expect(page.locator(".msg .pill").first()).toHaveText(sendsMail() ? "sent" : "not delivered");
  });

  test("Final headcount: provisional lines while the window is open", async ({ page }) => {
    await openEvent(page, EV);
    await openSection(page, "Final headcount");
    await expect(page.getByRole("heading", { name: "Provisional lines" })).toBeVisible();
    await expect(page.locator(".finalview pre.mono")).toContainText("G001 | NO_REPLY | 0");
  });

  test("a link straight to a section works, and Back/Forward move between sections", async ({ page }) => {
    await openEvent(page, EV, "guests");
    await expect(page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Guests/ })).toHaveAttribute("aria-current", "page");
    await openSection(page, "Mail");
    await expect(page).toHaveURL(/\/mail$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/guests$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/mail$/);
  });

  test("an event that does not exist says so and links back to Events", async ({ page }) => {
    await page.goto(`/#/event/${id("NOPE")}/seating`);
    await expect(page.getByRole("heading", { name: `${id("NOPE")} was not found` })).toBeVisible();
    await page.getByRole("link", { name: "Back to all events" }).click();
    await expect(page.locator("h1.pagetitle")).toHaveText("Events");
  });

  test("with no events, Events invites the first upload (state stubbed in the browser only)", async ({ page }) => {
    await page.route("**/api/state", (r) => r.fulfill({ json: { now: Date.now(), events: [], alerts: [], messages: [], uploads: [], scheduler: null } }));
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start with one guest list" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Scheduler" })).toContainText("not run yet");
    await page.getByRole("button", { name: "Upload a guest list" }).click();
    await expect(page.locator("h1.pagetitle")).toHaveText("New event");
  });

  test("keyboard: Tab reaches the sidebar first with a visible focus ring, Enter opens a page", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: /Basil & Brass/ })).toBeFocused();
    await page.keyboard.press("Tab");
    const newBtn = page.getByRole("button", { name: "New event" }).first();
    await expect(newBtn).toBeFocused();
    expect(await newBtn.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    const uploads = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Uploads/ });
    for (let i = 0; i < 8 && !(await uploads.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(uploads).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#\/uploads$/);
  });

  test("keyboard: a seat is reached with Tab, opened with Enter and closed with Escape", async ({ page }) => {
    await openEvent(page, EV);
    await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Seating/ }).focus();
    let focused = "";
    for (let i = 0; i < 40 && !/^G00\d /.test(focused); i++) {
      await page.keyboard.press("Tab");
      focused = (await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "")) ?? "";
    }
    expect(focused).toMatch(/^G00\d /);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toHaveCount(0);
  });

  test("deleting an event asks first: Keep it keeps it, Delete removes it and returns to Events", async ({ page, request }) => {
    await upload(request, { id: DEL, name: "Delete Me Dinner", capacity: 4, guests: 2, gap: 60, window: 120 });
    await openEvent(page, DEL);
    await page.getByRole("button", { name: "Delete event" }).click();
    const confirm = page.getByRole("group", { name: "Confirm delete" });
    await expect(confirm).toContainText("This cannot be undone.");
    await confirm.getByRole("button", { name: "Keep it" }).click();
    await expect(page.locator(".evheader h1")).toHaveText("Delete Me Dinner");
    await page.getByRole("button", { name: "Delete event" }).click();
    await page.getByRole("button", { name: `Delete ${DEL}` }).click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.locator("h1.pagetitle")).toHaveText("Events");
    await expect(page.getByText("Delete Me Dinner")).toHaveCount(0);
    const s = await (await request.get("/api/state")).json();
    expect(s.events.some((e: { event: { event_id: string } }) => e.event.event_id === DEL)).toBe(false);
    expect(s.messages.some((m: { event_id: string }) => m.event_id === DEL)).toBe(false);
  });

  test("the New event page lists the sample files, and Download serves the chosen one", async ({ page, request }) => {
    await gotoNew(page);
    const pick = page.getByRole("combobox", { name: "Sample file" });
    await expect(pick.locator("option")).toHaveCount(11); // placeholder + 5 valid samples + 5 bad ones
    await pick.selectOption("sample_valid_dinner.xlsx");
    const dl = page.getByRole("link", { name: "Download" });
    await expect(dl).toHaveAttribute("href", "/samples/sample_valid_dinner.xlsx");
    const r = await request.get("/samples/sample_valid_dinner.xlsx");
    expect(r.status()).toBe(200);
    expect((await r.body()).subarray(0, 2).toString()).toBe("PK"); // an xlsx is a zip
    // "Run sample" is not clicked: the samples carry fixed ids (EV-01...) that could be real events.
  });
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/events/${EV}`);
  await request.delete(`/api/events/${DEL}`);
});
