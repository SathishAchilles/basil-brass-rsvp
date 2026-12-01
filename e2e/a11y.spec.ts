import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { advance, gotoNew, openEvent, openHeadcount, reply, seedEvent } from "./helpers";

// WCAG 2.2 AA scan of every screen and its main states.
test.describe.configure({ mode: "serial" });

async function scan(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const found = r.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.slice(0, 4).map((n) => n.target.join(" ")).join("\n    ")}`);
  expect(found, `${label}: accessibility violations`).toEqual([]);
}

test.describe("accessibility (WCAG 2.2 AA)", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-AX", name: "Accessibility Dinner", capacity: 12, guests: 8, vips: [2] });
    await reply(request, "EV-AX", "G001", "Yes, coming with my wife.");
    await reply(request, "EV-AX", "G002", "Yes, bringing 2 friends.");
    await reply(request, "EV-AX", "G003", "Maybe, depends on work.");
    await reply(request, "EV-AX", "G004", "Can't make it, sorry.");
    await reply(request, "EV-AX", "G005", "Yes, 6 of us plus 5 cousins.");
    await seedEvent(request, { id: "EV-AXH", name: "Accessibility Gala", capacity: 40, guests: 10, vips: [1] });
    await reply(request, "EV-AXH", "G001", "Yes, bringing 3 colleagues.");
    await reply(request, "EV-AXH", "G002", "Yes, bringing 2 friends.");
  });

  test("New event page, including a rejected file", async ({ page }) => {
    await gotoNew(page);
    await scan(page, "upload");
    await page.setInputFiles("input[type=file]", "public/samples/bad_many_errors.xlsx");
    await expect(page.locator(".errbox")).toBeVisible();
    await scan(page, "upload rejected");
  });

  for (const [label, hash] of [["Events", "#/"], ["Needs attention", "#/attention"], ["Uploads", "#/uploads"], ["Event: Guests", "#/event/EV-AX/guests"], ["Event: Mail", "#/event/EV-AX/mail"], ["Event: Final headcount", "#/event/EV-AX/final"]] as const) {
    test(`${label} page`, async ({ page }) => {
      await page.goto("/" + hash);
      await expect(page.locator("h1.pagetitle")).toBeVisible();
      await page.waitForTimeout(300);
      await scan(page, label);
    });
  }

  test("Headcount: banquet table, guest thread open, open hall, and after close", async ({ page, request }) => {
    await openHeadcount(page, "EV-AX");
    await scan(page, "headcount table");
    await page.getByRole("button", { name: /^G001 Aarav Mehta, seat 4$/ }).click();
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toBeVisible();
    await scan(page, "headcount thread");
    await page.keyboard.press("Escape");
    await openEvent(page, "EV-AXH");
    await scan(page, "headcount hall");
    await advance(request, "EV-AX", 31);
    await openHeadcount(page, "EV-AX");
    await expect(page.locator(".count span")).toContainText("final");
    await scan(page, "headcount closed");
  });
});
