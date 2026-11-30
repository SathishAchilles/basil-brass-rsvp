import { test, expect } from "@playwright/test";
import { advance, reply, deleteEvent, openTab, sample } from "./helpers";

// sample_waitlist_demo.xlsx: EV-02, 8 guests, VIP G002 (Bhavna Shah), capacity 6, window 10.
test("[R07] a party that does not fit is waitlisted and told so in its thread", async ({ page, request }) => {
  await deleteEvent(request, "EV-02");
  await page.goto("/");
  await page.setInputFiles("input[type=file]", sample("sample_waitlist_demo.xlsx"));
  await expect(page.getByText("Started EV-02.")).toBeVisible();

  await reply(request, "EV-02", "G001", "Yes, bringing 3 colleagues."); // 4 seats
  await reply(request, "EV-02", "G003", "Yes, bringing 2 friends."); // 3 seats: does not fit in the 2 left
  await reply(request, "EV-02", "G004", "Yes, just me."); // 1 seat
  await advance(request, "EV-02", 11);

  await page.reload();
  await openTab(page, "Headcount");
  await page.locator("select").selectOption("EV-02");
  const lines = page.locator("pre.mono");
  await expect(lines).toContainText("G001 | ATTENDING | 4");
  await expect(lines).toContainText("G003 | WAITLISTED | 0");
  await expect(lines).toContainText("G004 | ATTENDING | 1");

  await openTab(page, "Mail threads");
  await page.locator("select").selectOption("EV-02");
  await page.getByRole("button", { name: /G003 Charu Nair/ }).click();
  await expect(page.getByText("[EV-02] You're on the waitlist")).toBeVisible();
});
