import { test, expect } from "@playwright/test";
import { openHeadcount, openTab, reply, seedEvent } from "./helpers";

// Laptop to desktop widths: nothing scrolls sideways, every tab and the whole seat map stay visible.
test.describe.configure({ mode: "serial" });
const SIZES = [[1024, 768], [1280, 800], [1440, 900], [1920, 1080]] as const;

test.describe("responsive layout", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-RS", name: "Responsive Dinner", capacity: 16, guests: 9, vips: [1] });
    await reply(request, "EV-RS", "G001", "Yes, bringing 2 friends.");
    await reply(request, "EV-RS", "G002", "Yes, coming with my wife.");
    await reply(request, "EV-RS", "G003", "Yes, 6 of us plus 5 cousins.");
  });

  for (const [w, h] of SIZES) {
    test(`${w}x${h}: Headcount and Mail threads fit the window`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await openHeadcount(page, "EV-RS");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll("body *")]
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").split(" ").join(".")} right=${Math.round(el.getBoundingClientRect().right)}`),
      );
      expect(overflow, `page scrolls sideways; elements past the edge: ${wide.join(" | ")}`).toBeLessThanOrEqual(0);
      const tabs = page.locator("nav.tabs button");
      await expect(tabs).toHaveCount(7);
      for (let i = 0; i < 7; i++) {
        const b = await tabs.nth(i).boundingBox();
        expect(b && b.x >= 0 && b.x + b.width <= w, `tab ${i} inside the window`).toBeTruthy();
      }
      const stage = await page.locator(".stage").boundingBox();
      const map = await page.locator("svg.map").boundingBox();
      expect(map!.x).toBeGreaterThanOrEqual(stage!.x - 1);
      expect(map!.x + map!.width).toBeLessThanOrEqual(stage!.x + stage!.width + 1);
      await expect(page.locator(".count b")).toBeVisible();
      await openTab(page, "Mail threads");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await expect(page.getByRole("button", { name: /Host inbox/ })).toBeVisible();
    });
  }
});
