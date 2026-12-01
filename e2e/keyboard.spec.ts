import { test, expect } from "@playwright/test";
import { gotoNew, openEvent, reply, seedEvent } from "./helpers";

// The whole host flow works without a mouse, with a visible focus indicator.
test.describe.configure({ mode: "serial" });

test.describe("keyboard", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-KB", name: "Keyboard Dinner", capacity: 10, guests: 6, vips: [1] });
    await reply(request, "EV-KB", "G002", "Yes, coming with my wife.");
    await reply(request, "EV-KB", "G001", "Yes, just me.");
  });

  test("the sidebar is reached first with Tab, opens pages with Enter, and shows a focus ring", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: /Basil & Brass/ })).toBeFocused();
    await page.keyboard.press("Tab");
    const newBtn = page.getByRole("button", { name: "New event" }).first();
    await expect(newBtn).toBeFocused();
    expect(await newBtn.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    const attention = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Needs attention/ });
    for (let i = 0; i < 6 && !(await attention.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(attention).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#\/attention$/);
    await expect(attention).toHaveAttribute("aria-current", "page");
  });

  test("a seat can be reached with Tab, opened with Enter and closed with Escape", async ({ page }) => {
    await openEvent(page, "EV-KB");
    await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Seating/ }).focus();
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
    await gotoNew(page);
    const drop = page.getByRole("button", { name: /Drop the .xlsx here/ });
    await drop.focus();
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    expect(await chooser).toBeTruthy();
  });
});
