import { test, expect } from "@playwright/test";
import { advance, reply, deleteEvent, gotoNew, openEvent, openThread, sample } from "./helpers";

// sample_valid_dinner.xlsx: EV-01, 12 guests, VIPs G003 (Charu Nair) and G004 (Dev Kapoor),
// capacity 14, gap 2, window 10. Host: host@basilbrass.example.
test.describe.configure({ mode: "serial" });

test.describe("host journey: upload, replies, close", () => {
  test.beforeAll(async ({ request }) => deleteEvent(request, "EV-01"));

  test("[R02] uploading the sample starts the event and every guest's invitation shows in Mail threads", async ({ page }) => {
    await gotoNew(page);
    await page.setInputFiles("input[type=file]", sample("sample_valid_dinner.xlsx"));
    await expect(page.getByText("Started EV-01.")).toBeVisible();
    // The new event opens on its own page, with the progress strip and invitations sent.
    await expect(page.locator(".evheader h1")).toHaveText("Sharma Anniversary Dinner");
    await expect(page.getByRole("list", { name: "Progress" })).toContainText("Sent to 12 guests");
    await openThread(page, "EV-01", "G001");
    await expect(page.getByText("[EV-01] You're invited: Sharma Anniversary Dinner")).toBeVisible();
    await expect(page.getByText(/Are you coming\?/).first()).toBeVisible();
  });

  test("a guest replies in their own words through the dashboard and the reading is shown", async ({ page, request }) => {
    await openThread(page, "EV-01", "G001");
    await page.getByRole("textbox").fill("Yes, coming with my wife, she's veg.");
    await page.getByRole("button", { name: "Send reply as guest" }).click();
    await expect(page.getByText("Gemini’s reading")).toBeVisible();
    await expect(page.locator(".reading code").first()).toHaveText("yes");
    // Other guests reply through the same API the box uses; G004 (VIP) stays silent.
    await reply(request, "EV-01", "G002", "Can't make it, sorry.");
    await reply(request, "EV-01", "G003", "Yes, bringing 2 friends.");
  });

  test("[R09] at close the host inbox has the Final headcount with exact lines and total", async ({ page, request }) => {
    await advance(request, "EV-01", 11);
    await openThread(page, "EV-01", "Host inbox");
    const final = page.locator(".msg").filter({ hasText: "[EV-01] Final headcount" });
    await expect(final).toHaveCount(1);
    const body = final.locator(".body");
    await expect(body).toContainText("G001 | ATTENDING | 2");
    await expect(body).toContainText("G002 | DECLINED | 0");
    await expect(body).toContainText("G003 | ATTENDING | 3");
    await expect(body).toContainText("G004 | NO_REPLY | 0");
    await expect(body).toContainText("Total headcount (including plus-ones): 5");
    await expect(body).toContainText("vegetarian: 1");
    await openEvent(page, "EV-01", "seating");
    await expect(page.getByText(/^Ready to send/)).toBeVisible();
  });

  test("[R08] the silent VIP is escalated to the host in a separate email and on Needs attention", async ({ page }) => {
    await openThread(page, "EV-01", "Host inbox");
    await expect(page.locator(".msg .subj").filter({ hasText: "ESCALATION [G004]" })).toHaveCount(1);
    // The event page lists it for the host, and so does Needs attention.
    await openEvent(page, "EV-01", "seating");
    await expect(page.locator(".attention")).toContainText("ESCALATION: VIP Dev Kapoor (G004) did not reply");
    await page.goto("/#/attention");
    await expect(page.getByRole("region", { name: "Open decisions" })).toContainText("EV-01");
    await expect(page.locator("main").getByText(/ESCALATION: VIP Dev Kapoor \(G004\) did not reply/).first()).toBeVisible();
  });
});
