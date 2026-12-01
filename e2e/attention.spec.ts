import { test, expect } from "@playwright/test";
import { openEvent, openSection, openTab, reply, seedEvent } from "./helpers";

// Decisions are visible wherever the host is: a count on "Needs attention" in the sidebar, the full
// list on that page, and the event's own items beside its seat map. "Open" goes straight to the guest.
test.describe.configure({ mode: "serial" });

test.describe("needs your attention", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-AT", name: "Attention Dinner", capacity: 20, guests: 6, vips: [1] });
    await reply(request, "EV-AT", "G003", "Yes, 6 of us plus 5 cousins."); // over 4 plus-ones: a host decision
  });

  const item = (page: import("@playwright/test").Page) => page.locator(".att-item").filter({ hasText: "Party of 11 from Charu Nair (G003)" });

  test("the sidebar counts open decisions on every page, the page lists them, the event shows its own, and there is no global timer", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Needs attention/ });
    for (const t of ["Events", "Uploads", "New event"] as const) {
      await openTab(page, t);
      await expect(nav.locator(".badge"), t).toBeVisible();
    }
    await openTab(page, "Needs attention");
    await expect(page.getByRole("region", { name: "Open decisions" }).locator(".att-item").filter({ hasText: "EV-AT" }).filter({ hasText: "(G003)" })).toBeVisible();
    await openEvent(page, "EV-AT");
    const rail = page.getByRole("complementary", { name: "Needs your attention" });
    await expect(rail.locator(".att-item").filter({ hasText: "(G003)" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Your events" }).getByRole("link", { name: /Attention Dinner/ })).toContainText("1");
    await expect(page.locator(".top, nav.tabs")).toHaveCount(0); // the old header with one global timer is gone
  });

  test("Open jumps to that guest on the event's seat map, which shows the event's own close time", async ({ page }) => {
    await page.goto("/#/attention");
    await item(page).filter({ hasText: "EV-AT" }).getByRole("button", { name: "Open" }).click();
    await expect(page).toHaveURL(/#\/event\/EV-AT\/seating$/);
    await expect(page.locator(".evheader .idchip")).toHaveText("EV-AT");
    await expect(page.locator(".evheader .when")).toContainText(/Closes \d\d:\d\d · \d+m \d\ds left/);
    await expect(page.getByRole("heading", { name: "Charu Nair · G003" })).toBeVisible();
    // Email text fills the drawer instead of wrapping word by word (measures the text itself, not its box).
    const textWidth = (sel: string) => page.locator(sel).first().evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const lines = [...r.getClientRects()].map((x) => x.width);
      return { text: Math.max(...lines), box: el.parentElement!.getBoundingClientRect().width };
    });
    const d = await textWidth(".thread.drawer .msg .body");
    expect(d.text, "drawer: longest line of email text").toBeGreaterThan(d.box * 0.6);
    await page.keyboard.press("Escape");
    await openSection(page, "Mail");
    await expect(page.locator(".thread h2")).toContainText("G001");
    const t = await textWidth(".thread .msg .body");
    expect(t.text, "Mail: longest line of email text").toBeGreaterThan(t.box * 0.6);
  });

  test("deciding beside the seat map removes the item, updates the map and clears the sidebar count", async ({ page }) => {
    await openEvent(page, "EV-AT");
    await item(page).getByRole("button", { name: "Accept" }).click();
    await expect(item(page)).toHaveCount(0);
    await expect(page.locator('svg.map [data-guest="G003"]')).toHaveCount(11);
    await expect(page.getByRole("navigation", { name: "Your events" }).getByRole("link", { name: /Attention Dinner/ }).locator(".badge")).toHaveCount(0);
  });
});
