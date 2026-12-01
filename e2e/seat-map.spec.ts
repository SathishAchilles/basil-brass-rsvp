import { test, expect } from "@playwright/test";
import { reply, deleteEvent, openTab, sample } from "./helpers";

// Banquet table: sample_valid_dinner.xlsx (EV-01, capacity 14, VIPs G003 Charu Nair and G004 Dev Kapoor).
// Open hall: sample_party_over_4.xlsx (EV-04, capacity 30, VIP G001 Aarav Mehta).
test.describe.configure({ mode: "serial" });

test.describe("seat map", () => {
  test.beforeAll(async ({ request }) => {
    await deleteEvent(request, "EV-01");
    await deleteEvent(request, "EV-04");
    await deleteEvent(request, "EV-05");
  });

  test("[R06][R07] the banquet table draws every seat, VIPs at the head, then reply order", async ({ page, request }) => {
    await page.goto("/");
    await page.setInputFiles("input[type=file]", sample("sample_valid_dinner.xlsx"));
    await expect(page.getByText("Started EV-01.")).toBeVisible();
    await reply(request, "EV-01", "G001", "Yes, coming with my wife.");
    await reply(request, "EV-01", "G002", "Yes, just me.");
    await reply(request, "EV-01", "G003", "Yes, bringing 2 friends."); // VIP replies last

    await openTab(page, "Headcount");
    const seats = page.locator("svg.map [data-seat]");
    await expect(seats).toHaveCount(14);
    await expect(page.locator(".count b")).toHaveText("6");
    // VIP party takes seats 1-3 even though it replied last; then G001 (2 seats), then G002.
    await expect(seats.nth(0)).toHaveAttribute("aria-label", "G003 Charu Nair, VIP, seat 1");
    await expect(seats.nth(1)).toHaveAttribute("aria-label", "+1 with G003 Charu Nair, seat 2");
    await expect(seats.nth(2)).toHaveAttribute("aria-label", "+2 with G003 Charu Nair, seat 3");
    await expect(seats.nth(3)).toHaveAttribute("aria-label", "G001 Aarav Mehta, seat 4");
    await expect(seats.nth(5)).toHaveAttribute("aria-label", /^G002 .*, seat 6$/);
    await expect(seats.nth(6)).toHaveAttribute("aria-label", "free, seat 7");
  });

  test("clicking a seat opens that guest's thread with the reply box", async ({ page }) => {
    await page.goto("/");
    await openTab(page, "Headcount");
    await page.locator("select").selectOption("EV-01");
    await page.getByRole("button", { name: "G001 Aarav Mehta, seat 4" }).click();
    await expect(page.getByRole("heading", { name: "Aarav Mehta · G001" })).toBeVisible();
    await expect(page.getByText("[EV-01] You're invited: Sharma Anniversary Dinner", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send reply as guest" })).toBeVisible();
    await page.getByRole("button", { name: "Close thread" }).click();
    await expect(page.locator("pre.mono")).toContainText("G001 | ATTENDING | 2");
  });

  test("[R06] a large event is drawn as an open hall, with a held party waiting outside the seats", async ({ page, request }) => {
    await page.goto("/");
    await page.setInputFiles("input[type=file]", sample("sample_party_over_4.xlsx"));
    await expect(page.getByText("Started EV-04.")).toBeVisible();
    await reply(request, "EV-04", "G001", "Yes, 6 of us plus 5 cousins."); // over 4 plus-ones: held for the host
    await reply(request, "EV-04", "G002", "Yes, bringing 2 friends.");

    await page.reload();
    await openTab(page, "Headcount");
    await page.locator("select").selectOption("EV-04");
    await expect(page.locator("svg.map [data-seat]")).toHaveCount(30);
    await expect(page.locator("svg.map").getByText("Head of the hall")).toBeVisible();
    await expect(page.locator('svg.map [aria-label="G002 Bhavna Shah, seat 1"]')).toHaveCount(1);
    await expect(page.getByRole("button", { name: "G001 · party of 11 held for your decision" })).toBeVisible();
    await expect(page.locator(".count b")).toHaveText("3");
  });

  test("[R06][R07] the large sample (120 seats) runs from the Upload dropdown as an open hall, VIPs in front", async ({ page, request }) => {
    await page.goto("/");
    await page.getByLabel("Sample file").selectOption("sample_large_hall.xlsx");
    await page.getByRole("button", { name: "Run sample" }).click();
    await expect(page.getByText("Started EV-05.")).toBeVisible();
    await expect(page.getByText("Invitations are going out to 110 guests.")).toBeVisible();
    await reply(request, "EV-05", "G050", "Yes, bringing 2 friends."); // early non-VIP reply
    await reply(request, "EV-05", "G015", "Yes, coming with my wife."); // VIP replies later
    await reply(request, "EV-05", "G001", "Yes, just me."); // VIP

    await openTab(page, "Headcount");
    await page.locator("#event-pick").selectOption("EV-05");
    await expect(page.locator("svg.map [data-seat]")).toHaveCount(120);
    await expect(page.locator("svg.map").getByText("Head of the hall")).toBeVisible();
    await expect(page.locator(".count b")).toHaveText("6");
    // VIP parties take the front seats in reply order among themselves, then G050.
    await expect(page.locator('svg.map [data-seat="1"]')).toHaveAttribute("data-guest", "G015");
    await expect(page.locator('svg.map [data-seat="3"]')).toHaveAttribute("data-guest", "G001");
    await expect(page.locator('svg.map [data-guest="G050"]')).toHaveCount(3);
    await expect(page.locator('svg.map [data-seat="4"]')).toHaveAttribute("data-guest", "G050");
    await expect(page.locator("svg.map .vipzone")).toHaveCount(1);
  });
});
