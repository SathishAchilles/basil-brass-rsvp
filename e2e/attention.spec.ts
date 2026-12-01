import { test, expect } from "@playwright/test";
import { openTab, reply, seedEvent } from "./helpers";

// The "Needs your attention" sidebar is visible on every tab and links straight to the guest.
test.describe.configure({ mode: "serial" });

test.describe("attention sidebar", () => {
  test.beforeAll(async ({ request }) => {
    await seedEvent(request, { id: "EV-AT", name: "Attention Dinner", capacity: 20, guests: 6, vips: [1] });
    await reply(request, "EV-AT", "G003", "Yes, 6 of us plus 5 cousins."); // over 4 plus-ones: a host decision
  });

  test("is visible on every tab with the open decision, and there is no global timer", async ({ page }) => {
    await page.goto("/");
    for (const t of ["Upload", "Events", "Guests", "Mail threads", "Host alerts", "Headcount", "Errors"]) {
      await openTab(page, t);
      const bar = page.getByRole("complementary", { name: "Needs your attention" });
      await expect(bar, t).toBeVisible();
      await expect(bar.locator(".att-item").filter({ hasText: "EV-AT" }).filter({ hasText: "Party of 11 from Charu Nair (G003)" }), t).toBeVisible();
    }
    await expect(page.locator(".live")).toHaveCount(0);
  });

  test("Open jumps to that guest on the event's seat map, which shows the event's own close time", async ({ page }) => {
    await page.goto("/");
    await openTab(page, "Upload");
    const it = page.locator(".attention .att-item").filter({ hasText: "EV-AT" }).filter({ hasText: "(G003)" });
    await it.getByRole("button", { name: "Open" }).click();
    await expect(page.locator("nav.tabs button.on")).toContainText("Headcount");
    await expect(page.locator(".stagehead small")).toHaveText("EV-AT");
    await expect(page.locator(".stagehead .when")).toContainText(/Closes \d\d:\d\d · \d+m \d\ds left/);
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
    await openTab(page, "Mail threads");
    await page.locator("#event-pick").selectOption("EV-AT");
    const t = await textWidth(".thread .msg .body");
    expect(t.text, "Mail threads: longest line of email text").toBeGreaterThan(t.box * 0.6);
  });

  test("deciding from the sidebar removes the item and updates the seat map", async ({ page }) => {
    await page.goto("/");
    await openTab(page, "Headcount");
    await page.locator("#event-pick").selectOption("EV-AT");
    const it = page.locator(".attention .att-item").filter({ hasText: "EV-AT" }).filter({ hasText: "(G003)" });
    await it.getByRole("button", { name: "Accept" }).click();
    await expect(it).toHaveCount(0);
    await expect(page.locator('svg.map [data-guest="G003"]')).toHaveCount(11);
  });
});
