import { test, expect } from "@playwright/test";
import fs from "node:fs";
import { advance, gotoNew, openEvent, openHeadcount, openTab, reply, seedEvent, state } from "./helpers";

// Host and guest journeys beyond the happy path, all driven through the UI.
test.describe.configure({ mode: "serial" });

test.describe("UX flows", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-FL", name: "Flows Dinner", capacity: 20, guests: 8, vips: [1] });
    await reply(request, "EV-FL", "G002", "Yes, 6 of us plus 5 cousins.");
    await reply(request, "EV-FL", "G003", "Yes, 6 of us plus 5 cousins.");
  });

  const item = (page: import("@playwright/test").Page, text: string) => page.locator(".attention .att-item").filter({ hasText: text });
  const seatsOf = (page: import("@playwright/test").Page, gid: string) => page.locator(`svg.map [data-guest="${gid}"]`);

  test("Accept on a held party seats it from the seat map", async ({ page }) => {
    await openHeadcount(page, "EV-FL");
    await expect(page.getByRole("button", { name: "G002 · party of 11 held for your decision" })).toBeVisible();
    await item(page, "(G002)").getByRole("button", { name: "Accept" }).click();
    await expect(page.getByRole("button", { name: "G002 · party of 11 held for your decision" })).toHaveCount(0);
    await expect(seatsOf(page, "G002")).toHaveCount(11);
    await expect(page.locator(".count b")).toHaveText("11");
  });

  test("Decline on a held party moves it to declined", async ({ page }) => {
    await openHeadcount(page, "EV-FL");
    await item(page, "(G003)").getByRole("button", { name: "Decline" }).click();
    await expect(page.getByRole("button", { name: "G003 · party of 11 held for your decision" })).toHaveCount(0);
    await expect(seatsOf(page, "G003")).toHaveCount(0);
  });

  test("replying as a not-yet-seated guest from the Headcount panel seats them", async ({ page }) => {
    await openHeadcount(page, "EV-FL");
    await page.locator("button.who").filter({ hasText: "G004 Dev Kapoor" }).click();
    await page.getByRole("textbox").fill("Yes, coming with my wife.");
    await page.getByRole("button", { name: "Send reply as guest" }).click();
    await expect(page.locator(".msg.in").filter({ hasText: "Yes, coming with my wife." })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(seatsOf(page, "G004")).toHaveCount(2);
  });

  test("a reply after close becomes a host decision and the map is locked", async ({ page, request }) => {
    await advance(request, "EV-FL", 31);
    await reply(request, "EV-FL", "G005", "Sorry, just realised I can come after all, just me.");
    await openHeadcount(page, "EV-FL");
    await expect(page.locator(".count span")).toContainText("final");
    await expect(item(page, "Late reply from Esha Joshi (G005)")).toBeVisible();
    await expect(page.locator(".evheader .when")).toContainText("Closed");
    await expect(page.locator(".evheader .when")).toContainText("[EV-FL] Final headcount sent to host@basilbrass.example");
    await expect(page.getByRole("list", { name: "Progress" }).locator(".step.done")).toHaveCount(5);
    await openTab(page, "Needs attention");
    await expect(page.getByText(/Late reply from Esha Joshi \(G005\)/).first()).toBeVisible();
  });

  test("every shipped bad file is rejected on screen and starts no event", async ({ page, request }) => {
    const bad = fs.readdirSync("public/samples").filter((f) => f.startsWith("bad_"));
    expect(bad.length).toBeGreaterThanOrEqual(5);
    await gotoNew(page);
    for (const f of bad) {
      const before = (await state(request)).messages.filter((m) => m.guest_id !== null && m.direction === "out").length;
      await page.setInputFiles("input[type=file]", `public/samples/${f}`);
      await expect(page.locator(".errbox"), f).toContainText("This file was rejected. Nothing was sent to guests.");
      expect((await state(request)).messages.filter((m) => m.guest_id !== null && m.direction === "out").length, f).toBe(before);
    }
    await openTab(page, "Uploads");
    await expect(page.getByRole("region", { name: "bad_many_errors.xlsx" }).first()).toContainText("Rejected");
  });

  test("deleting an event from its page asks first, then removes it and returns to Events", async ({ page, request }) => {
    await seedEvent(request, { id: "EV-DEL", name: "Delete Me Dinner", capacity: 10, guests: 3 });
    await page.goto("/");
    await page.getByRole("list", { name: "All events" }).getByRole("link", { name: /Delete Me Dinner/ }).click();
    await expect(page.locator(".evheader h1")).toHaveText("Delete Me Dinner");
    await page.getByRole("button", { name: "Delete event" }).click();
    const confirm = page.getByRole("group", { name: "Confirm delete" });
    await expect(confirm).toContainText("This cannot be undone.");
    await confirm.getByRole("button", { name: "Keep it" }).click();
    await expect(page.locator(".evheader h1")).toHaveText("Delete Me Dinner");
    await page.getByRole("button", { name: "Delete event" }).click();
    await page.getByRole("button", { name: "Delete EV-DEL" }).click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.locator("h1.pagetitle")).toHaveText("Events");
    await expect(page.getByText("Delete Me Dinner")).toHaveCount(0);
    expect((await (await request.get("/api/state")).json()).events.some((e: { event: { event_id: string } }) => e.event.event_id === "EV-DEL")).toBe(false);
  });
});
