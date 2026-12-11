import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { gotoNew, openEvent, openSection } from "../e2e/helpers";
import { id, reply, upload } from "./prod";

// WCAG 2.2 AA on every page and main state, and layout from phone to desktop, on production.
test.describe.configure({ mode: "serial" });
const EV = id("AX");

async function scan(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const found = r.violations.map((v) => `${v.id} (${v.impact}): ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
  expect(found, `${label}: accessibility violations`).toEqual([]);
}

test.beforeAll(async ({ request }) => {
  await upload(request, { id: EV, name: "Access Dinner", capacity: 12, guests: 6, vips: [2], gap: 60, window: 120 });
  await reply(request, EV, "G001", "Yes, coming with my wife.");
  await reply(request, EV, "G002", "Yes, bringing 2 friends.");
});
test.afterAll(async ({ request }) => {
  await request.delete(`/api/events/${EV}`);
});

test.describe("accessibility (WCAG 2.2 AA)", () => {
  test("New event page", async ({ page }) => {
    await gotoNew(page);
    await scan(page, "New event");
  });

  for (const [label, hash] of [["Events", "#/"], ["Needs attention", "#/attention"], ["Uploads", "#/uploads"]] as const) {
    test(`${label} page`, async ({ page }) => {
      await page.goto("/" + hash);
      await expect(page.locator("h1.pagetitle")).toBeVisible();
      await page.waitForTimeout(500);
      await scan(page, label);
    });
  }

  for (const s of ["seating", "guests", "mail", "final"] as const) {
    test(`event page: ${s}`, async ({ page }) => {
      await openEvent(page, EV, s);
      await page.waitForTimeout(500);
      await scan(page, `event ${s}`);
    });
  }

  test("event page with a guest's thread drawer open", async ({ page }) => {
    await openEvent(page, EV);
    await page.getByRole("button", { name: /^G001 Aarav Mehta, seat \d+$/ }).click();
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toBeVisible();
    await scan(page, "thread drawer");
  });
});

const SIZES = [[390, 844], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]] as const;
test.describe("responsive layout", () => {
  for (const [w, h] of SIZES) {
    test(`${w}x${h}: no sideways scroll, navigation and the whole seat map visible, Mail fits`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await openEvent(page, EV);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "page scrolls sideways").toBeLessThanOrEqual(0);
      const links = page.getByRole("navigation", { name: "Main" }).getByRole("link");
      await expect(links).toHaveCount(3);
      for (let i = 0; i < 3; i++) await expect(links.nth(i)).toBeInViewport();
      for (const s of ["Seating", "Guests", "Mail", "Final headcount"]) {
        const b = await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: new RegExp(`^${s}`) }).boundingBox();
        expect(b && b.x >= 0 && b.x + b.width <= w, `section ${s} inside the window`).toBeTruthy();
      }
      const stage = (await page.locator(".stage").boundingBox())!;
      const map = (await page.locator("svg.map").boundingBox())!;
      expect(map.x).toBeGreaterThanOrEqual(stage.x - 1);
      expect(map.x + map.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
      await openSection(page, "Mail");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await expect(page.getByRole("button", { name: /Host inbox/ })).toBeVisible();
    });
  }
});
