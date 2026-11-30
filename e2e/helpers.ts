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

export async function openTab(page: Page, name: string) {
  // Tab buttons can carry a count badge ("Host alerts 2"), so match the start of the label.
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.locator("nav.tabs button").filter({ hasText: new RegExp(`^${esc}`) }).click();
}

type State = { messages: { event_id: string; guest_id: string | null; kind: string; subject: string; body: string; to_addr: string | null; direction: string }[] };
export async function state(request: APIRequestContext): Promise<State> {
  return (await (await request.get("/api/state")).json()) as State;
}
