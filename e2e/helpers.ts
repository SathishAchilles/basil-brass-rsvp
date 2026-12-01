import { expect, type APIRequestContext, type Page } from "@playwright/test";
import path from "node:path";

export const sample = (f: string) => path.join(process.cwd(), "public", "samples", f);

/** Move one event's clock forward (test-only route) and run a tick. */
export async function advance(request: APIRequestContext, eventId: string, minutes: number) {
  const res = await request.post("/api/test/advance", { data: { eventId, minutes } });
  expect(res.status(), await res.text()).toBe(200);
}

/** Reply as a guest through the API (same path the Mail threads box uses). */
export async function reply(request: APIRequestContext, eventId: string, guestId: string, text: string) {
  const res = await request.post("/api/reply", { data: { eventId, guestId, text } });
  expect(res.status(), await res.text()).toBe(200);
}

export async function deleteEvent(request: APIRequestContext, eventId: string) {
  await request.delete(`/api/events/${eventId}`);
}

/** Global pages in the sidebar: "Events", "Needs attention", "Uploads"; "New event" is the button. */
export async function openTab(page: Page, name: "Events" | "Needs attention" | "Uploads" | "New event") {
  if (name === "New event") {
    await page.getByRole("button", { name: "New event" }).first().click();
  } else {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${name}`) }).click();
  }
  await expect(page.locator("h1.pagetitle")).toHaveText(name === "Needs attention" ? "Needs your attention" : name);
}

/** The New event page, where a file is uploaded. */
export async function gotoNew(page: Page) {
  await page.goto(`/?v=${Date.now()}#/new`); // a fresh load, not just a hash change
  await expect(page.locator("h1.pagetitle")).toHaveText("New event");
}

export type Section = "seating" | "guests" | "mail" | "final";
/** One event's page, on a section (seating by default). */
export async function openEvent(page: Page, eventId: string, section: Section = "seating") {
  // A fresh load every time: a hash-only change would show state up to 3 s old.
  await page.goto(`/?v=${Date.now()}#/event/${eventId}/${section}`);
  await expect(page.locator(".evheader .idchip")).toHaveText(eventId);
}
/** Switch section on the event page that is already open. */
export async function openSection(page: Page, label: "Seating" | "Guests" | "Mail" | "Final headcount") {
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: new RegExp(`^${label}`) }).click();
}

type State = { messages: { event_id: string; guest_id: string | null; kind: string; subject: string; body: string; to_addr: string | null; direction: string }[] };
export async function state(request: APIRequestContext): Promise<State> {
  return (await (await request.get("/api/state")).json()) as State;
}

const NAMES = ["Aarav Mehta", "Bhavna Shah", "Charu Nair", "Dev Kapoor", "Esha Joshi", "Farhan Qureshi", "Gauri Patil", "Harsh Vora", "Ishita Rao", "Jay Deshmukh", "Kavya Menon", "Lakshya Bose", "Meera Iyer", "Neil Dsouza", "Ojas Kulkarni", "Pooja Sinha"];

/** Build an event workbook in memory: guests G001.. with the given VIP positions (1-based). */
export async function eventFile(o: { id: string; name: string; capacity: number; guests: number; vips?: number[]; gap?: number; window?: number }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet("Guests");
  g.addRow(["guest_id", "name", "email", "vip"]);
  for (let i = 1; i <= o.guests; i++) {
    const nm = NAMES[(i - 1) % NAMES.length] + (i > NAMES.length ? ` ${i}` : "");
    g.addRow([`G${String(i).padStart(3, "0")}`, nm, `g${i}.${o.id.toLowerCase()}@example.com`, o.vips?.includes(i) ? "Yes" : "No"]);
  }
  const e = wb.addWorksheet("Event");
  e.addRow(["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"]);
  e.addRow([o.id, o.name, o.capacity, "host@basilbrass.example", o.gap ?? 5, o.window ?? 30]);
  return { name: `${o.id}.xlsx`, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
}

/** Create an event through the API (fresh: any earlier event with the same id is deleted first). */
export async function seedEvent(request: APIRequestContext, o: Parameters<typeof eventFile>[0]) {
  await deleteEvent(request, o.id);
  const res = await request.post("/api/upload", { multipart: { file: await eventFile(o) } });
  const j = await res.json();
  expect(j.ok, JSON.stringify(j.errors)).toBe(true);
}

/** Open the Headcount tab on one event. */
export async function openHeadcount(page: Page, eventId: string) {
  await openEvent(page, eventId, "seating");
}

/** Switch the fake Gemini server into (or out of) an outage. Always reset in afterEach. */
export async function geminiDown(request: APIRequestContext, down: boolean) {
  const res = await request.post("http://127.0.0.1:3319/mode", { data: { down } });
  expect(res.ok()).toBe(true);
}

/** Open one thread in Mail threads ("G001" or "Host inbox") and return its messages. */
export async function openThread(page: Page, eventId: string, who: string) {
  await openEvent(page, eventId, "mail");
  const esc = who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.locator('nav[aria-label="Threads"] button').filter({ hasText: new RegExp(`^\\s*${esc}`) }).click();
  await expect(page.locator(".thread h2")).toContainText(who === "Host inbox" ? "Host inbox" : who);
  return page.locator(".msg");
}

/** Kinds of the messages shown in the open thread, in order, e.g. ["invitation", "reply", "reminder 1"]. */
export async function threadKinds(page: Page) {
  return page.locator(".msg .meta span:nth-child(3)").allInnerTexts();
}

/** Reply as the guest whose thread is open, through the reply box. */
export async function replyInThread(page: Page, text: string) {
  await page.getByRole("textbox").fill(text);
  await page.getByRole("button", { name: "Send reply as guest" }).click();
  await expect(page.locator(".msg.in").filter({ hasText: text }).last()).toBeVisible();
}
