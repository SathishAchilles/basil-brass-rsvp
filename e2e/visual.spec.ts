import { test, expect } from "@playwright/test";
import { advance, openHeadcount, reply, seedEvent } from "./helpers";

// Screenshot comparison of the seat map states. Clock-dependent text is masked.
test.describe.configure({ mode: "serial" });

test.describe("visual regression", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-VIS", name: "Visual Dinner", capacity: 14, guests: 12, vips: [3, 4] });
    for (const [g, t] of [["G001", "Yes, coming with my wife, she's veg."], ["G002", "Can't make it, sorry."], ["G006", "Yes, the whole family is coming."], ["G008", "Yes, just me, I'm vegan."], ["G011", "Yes, coming with my wife."], ["G003", "Yes, bringing 2 friends."], ["G010", "Yes, 6 of us plus 5 cousins."]])
      await reply(request, "EV-VIS", g, t);
    await seedEvent(request, { id: "EV-VISH", name: "Visual Gala", capacity: 48, guests: 16, vips: [1, 2] });
    for (const [g, t] of [["G001", "Yes, bringing 3 colleagues."], ["G002", "Yes, coming with my wife."], ["G003", "Yes, bringing 4 family members."], ["G004", "Yes, just me."], ["G005", "Yes, bringing 2 friends."], ["G006", "Yes, 6 of us plus 5 cousins."]])
      await reply(request, "EV-VISH", g, t);
  });

  const masks = (page: import("@playwright/test").Page) => [page.locator(".evheader .when"), page.locator(".progress"), page.locator(".msg .meta"), page.locator(".sidebar .badge"), page.locator(".sched")];

  // The sidebar's event list and the attention rail show every event in the shared test database,
  // so they are hidden for stable images.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const s = document.createElement("style");
        s.textContent = ".attention, .evnav{visibility:hidden}";
        document.head.appendChild(s);
      });
    });
  });

  test("banquet table, live", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHeadcount(page, "EV-VIS");
    await expect(page).toHaveScreenshot("table-live.png", { mask: masks(page), animations: "disabled", maxDiffPixelRatio: 0.01 });
  });

  test("guest thread open from a seat", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHeadcount(page, "EV-VIS");
    await page.getByRole("button", { name: /^G001 Aarav Mehta, seat 4$/ }).click();
    await page.mouse.move(2, 2);
    await expect(page).toHaveScreenshot("table-thread.png", { mask: masks(page), animations: "disabled", maxDiffPixelRatio: 0.01 });
  });

  test("open hall", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHeadcount(page, "EV-VISH");
    await expect(page).toHaveScreenshot("hall-live.png", { mask: masks(page), animations: "disabled", maxDiffPixelRatio: 0.01 });
  });

  test("banquet table, closed", async ({ page, request }) => {
    await advance(request, "EV-VIS", 31);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHeadcount(page, "EV-VIS");
    await expect(page.locator(".count span")).toContainText("final");
    await expect(page).toHaveScreenshot("table-closed.png", { mask: masks(page), animations: "disabled", maxDiffPixelRatio: 0.01 });
  });
});
