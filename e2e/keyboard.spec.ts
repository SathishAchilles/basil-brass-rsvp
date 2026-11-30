import { test, expect } from "@playwright/test";
import { reply, seedEvent } from "./helpers";

// The whole host flow works without a mouse, with a visible focus indicator.
test.describe.configure({ mode: "serial" });

test.describe("keyboard", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-KB", name: "Keyboard Dinner", capacity: 10, guests: 6, vips: [1] });
    await reply(request, "EV-KB", "G002", "Yes, coming with my wife.");
    await reply(request, "EV-KB", "G001", "Yes, just me.");
  });

  test("tabs are reachable with Tab, switch with Enter, and show a focus ring", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    const first = page.locator("nav.tabs button").first();
    await expect(first).toBeFocused();
    expect(await first.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
    await expect(page.locator("nav.tabs button").nth(5)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("nav.tabs button").nth(5)).toHaveAttribute("aria-current", "page");
  });

  test("a seat can be reached with Tab, opened with Enter and closed with Escape", async ({ page }) => {
    await page.goto("/");
    await page.locator("nav.tabs button").filter({ hasText: /^Headcount/ }).click();
    await page.locator("#event-pick").selectOption("EV-KB");
    await page.locator("#event-pick").focus();
    let label = "";
    for (let i = 0; i < 40 && label !== "G001 Aarav Mehta, VIP, seat 1"; i++) {
      await page.keyboard.press("Tab");
      label = (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) ?? "";
    }
    expect(label).toBe("G001 Aarav Mehta, VIP, seat 1");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Aarav Mehta · G001" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Aarav Mehta · G001" })).toHaveCount(0);
    await expect(page.locator("pre.mono")).toBeVisible();
  });

  test("the upload drop zone opens the file picker from the keyboard", async ({ page }) => {
    await page.goto("/");
    const drop = page.getByRole("button", { name: /Drop the .xlsx here/ });
    await drop.focus();
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    expect(await chooser).toBeTruthy();
  });
});
