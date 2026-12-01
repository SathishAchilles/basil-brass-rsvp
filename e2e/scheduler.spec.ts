import { test, expect } from "@playwright/test";
import { seedEvent } from "./helpers";

// Reminders and closes are driven by the backend (pg_cron in production, a local timer in
// development). The dashboard only reads state; these tests pin that down.
test.describe("backend scheduler", () => {
  test("the dashboard never calls /api/tick, on load or while it stays open", async ({ page }) => {
    const ticks: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/tick") ticks.push(r.method());
    });
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await page.waitForTimeout(16_000); // the old page called it at once and every 15 s
    expect(ticks).toEqual([]);
  });

  test("the header shows when the backend scheduler last ran and who called it", async ({ page, request }) => {
    await seedEvent(request, { id: "EV-SCH", name: "Scheduler Dinner", capacity: 4, guests: 2 });
    const r = await request.post("/api/tick", { headers: { "x-tick-source": "pg_cron" } });
    expect(r.ok()).toBe(true);
    await page.goto("/");
    const s = page.getByRole("status").filter({ hasText: "Scheduler" });
    await expect(s).toContainText(/Scheduler ran \d+s ago/);
    await expect(s).toContainText("pg_cron");
    await expect(s).not.toHaveClass(/stale/);
  });
});
