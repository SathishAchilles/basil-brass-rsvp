import { test, expect } from "@playwright/test";
import { advance, deleteEvent, eventFile, gotoNew, openEvent, reply, seedEvent } from "./helpers";

// The event-first flow: New event -> the event's own page (header, progress, sections) -> back to Events.
test.describe.configure({ mode: "serial" });

test.describe("event-first navigation", () => {
  test("uploading a guest list opens the new event's page, and Back returns to New event", async ({ page, request }) => {
    await deleteEvent(request, "EV-NV");
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", await eventFile({ id: "EV-NV", name: "Navigation Dinner", capacity: 10, guests: 4, vips: [1], gap: 5, window: 30 }));
    await expect(page).toHaveURL(/#\/event\/EV-NV\/seating$/);
    await expect(page.getByRole("status").filter({ hasText: "Started EV-NV." })).toContainText("Invitations are going out to 4 guests.");
    await expect(page.locator(".evheader h1")).toHaveText("Navigation Dinner");
    await expect(page.locator(".evheader .idchip")).toHaveText("EV-NV");
    const progress = page.getByRole("list", { name: "Progress" });
    await expect(progress.getByRole("listitem").filter({ hasText: "Invitations" })).toContainText("Sent to 4 guests");
    await expect(progress.locator('[aria-current="step"]')).toContainText("Reminder 1");
    await expect(page.getByRole("navigation", { name: "Your events" }).getByRole("link", { name: /Navigation Dinner/ })).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(page.locator("h1.pagetitle")).toHaveText("New event");
  });

  test("the progress strip follows the run: reminder 1 sent to the silent guests, then reminder 2 is next", async ({ page, request }) => {
    await reply(request, "EV-NV", "G002", "Yes, just me.");
    await advance(request, "EV-NV", 6);
    await openEvent(page, "EV-NV");
    const progress = page.getByRole("list", { name: "Progress" });
    await expect(progress.getByRole("listitem").filter({ hasText: "Reminder 1" })).toContainText("Sent to 3 silent guests");
    await expect(progress.locator('[aria-current="step"]')).toContainText("Reminder 2");
  });

  test("Events lists every event with where it is, and a row opens that event", async ({ page }) => {
    await page.goto("/");
    const row = page.getByRole("list", { name: "All events" }).getByRole("listitem").filter({ hasText: "Navigation Dinner" });
    await expect(row).toContainText("EV-NV");
    await expect(row).toContainText("Collecting replies");
    await expect(row).toContainText(/Next: reminder 2 at \d\d:\d\d/);
    await expect(row).toContainText(/\d+ of 10 seats/);
    await row.getByRole("link").click();
    await expect(page).toHaveURL(/#\/event\/EV-NV\/seating$/);
  });

  test("each section has its own address: a link straight to Guests opens the guest table", async ({ page }) => {
    await openEvent(page, "EV-NV", "guests");
    await expect(page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Guests/ })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("region", { name: "Guests" }).locator("tbody tr")).toHaveCount(4);
    await page.getByRole("region", { name: "Guests" }).locator("tr").filter({ hasText: "G002" }).getByRole("button", { name: "Thread" }).click();
    await expect(page).toHaveURL(/#\/event\/EV-NV\/seating$/);
    await expect(page.getByRole("heading", { name: /· G002$/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Final headcount/ }).click();
    await expect(page.getByRole("heading", { name: "Provisional lines" })).toBeVisible();
  });

  test("an event that does not exist says so and links back to Events", async ({ page }) => {
    await page.goto("/#/event/EV-NOPE/seating");
    await expect(page.getByRole("heading", { name: "EV-NOPE was not found" })).toBeVisible();
    await page.getByRole("link", { name: "Back to all events" }).click();
    await expect(page.locator("h1.pagetitle")).toHaveText("Events");
  });

  test("with no events, Events invites the first upload", async ({ page }) => {
    // Other specs share this server, so the browser is handed an empty state.
    await page.route("**/api/state", (r) => r.fulfill({ json: { now: Date.now(), events: [], alerts: [], messages: [], uploads: [], scheduler: null } }));
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start with one guest list" })).toBeVisible();
    await page.getByRole("button", { name: "Upload a guest list" }).click();
    await expect(page.locator("h1.pagetitle")).toHaveText("New event");
    await expect(page.getByRole("status").filter({ hasText: "Scheduler" })).toContainText("not run yet");
  });
});

test("a seeded event is reachable from the sidebar on any page", async ({ page, request }) => {
  await seedEvent(request, { id: "EV-NV2", name: "Sidebar Supper", capacity: 6, guests: 2 });
  await page.goto("/#/uploads");
  await page.getByRole("navigation", { name: "Your events" }).getByRole("link", { name: /Sidebar Supper/ }).click();
  await expect(page.locator(".evheader h1")).toHaveText("Sidebar Supper");
});
