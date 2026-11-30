import { test, expect } from "@playwright/test";
import { openTab, sample, state } from "./helpers";

test("[R01] a file with many problems is rejected on screen and nothing goes to guests", async ({ page, request }) => {
  const guestMailBefore = (await state(request)).messages.filter((m) => m.direction === "out" && m.guest_id !== null).length;
  await page.goto("/");
  await page.setInputFiles("input[type=file]", sample("bad_many_errors.xlsx"));
  const err = page.locator(".errbox");
  await expect(err).toContainText("This file was rejected. Nothing was sent to guests.");
  await expect(err).toContainText("The host has been emailed.");
  await expect(err).toContainText("Invalid field found: venue_capacity (Event, row 2)");
  expect(await err.locator("li").count()).toBeGreaterThanOrEqual(8);

  await openTab(page, "Events");
  await expect(page.getByText("EV 95")).toHaveCount(0);

  const after = await state(request);
  expect(after.messages.filter((m) => m.direction === "out" && m.guest_id !== null).length).toBe(guestMailBefore);
  const rejected = after.messages.filter((m) => m.kind === "file_rejected");
  expect(rejected.length).toBeGreaterThanOrEqual(1);
  expect(rejected.at(-1)!.to_addr).toBe("host@basilbrass.example");
});
