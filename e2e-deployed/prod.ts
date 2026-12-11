import { expect, request as pwRequest, type APIRequestContext } from "@playwright/test";
import { eventFile } from "../e2e/helpers";

// Shared by the production suite. Every event id it creates carries the run's stamp, so cleanup can
// find and delete exactly what this run made and nothing else on the live database.

export const STAMP = process.env.SMOKE_STAMP!;
/** A stamped event id, e.g. id("UI") -> "EV-PT-LX3K9A-UI". */
export const id = (tag: string) => `EV-PT-${STAMP}-${tag}`;
export const isOurs = (eventId: string | null | undefined) => !!eventId && eventId.includes(`EV-PT-${STAMP}-`);

/** The scheduled events, created in global setup so their real clocks run while the other specs do. */
export const SCHED = {
  main: id("SCH"), // gap 1, window 3: reminders, VIP heads-up, waitlist, escalation, final headcount
  short: id("SHORT"), // gap 1, window 2: reminder 2 would land on the close, so it is not sent
  vipcap: id("VIPCAP"), // capacity 2, three VIP couples: VIPs exceed capacity
} as const;

export type Msg = { id: number; event_id: string; guest_id: string | null; direction: "in" | "out"; kind: string; subject: string; body: string; to_addr: string | null; created_at: number; delivery: string; reading: { status: string; plus_ones: number | null; source?: string } | null };
export type Alert = { id: number; event_id: string; guest_id: string | null; type: string; title: string; status: string; needs_decision: boolean; created_at: number };
export type EvView = {
  event: { event_id: string; status: string; started_at: number; close_at: number; closed_at: number | null; final_body: string | null; warnings: string[] };
  counts: { invited: number; replied: number; attending: number; waitlisted: number; declined: number; noReply: number };
  seatsUsed: number;
  lines: { guest_id: string; status: string; seats: number }[];
  guests: { guest_id: string; status: string; reminders_sent: number; answered: string; plus_ones: number }[];
  isFinal: boolean;
};
export type State = { now: number; events: EvView[]; alerts: Alert[]; messages: Msg[]; uploads: { id: number; event_id: string | null; ok: boolean; filename: string }[]; scheduler: { lastAt: number; source: string } | null };

export async function getState(request: APIRequestContext): Promise<State> {
  const r = await request.get("/api/state");
  expect(r.ok(), `GET /api/state ${r.status()}`).toBe(true);
  return (await r.json()) as State;
}
export const eventOf = (s: State, eventId: string) => s.events.find((e) => e.event.event_id === eventId);
export const msgsOf = (s: State, eventId: string, guestId?: string | null) =>
  s.messages.filter((m) => m.event_id === eventId && (guestId === undefined || m.guest_id === guestId));
export const kindsOf = (s: State, eventId: string, guestId: string) => msgsOf(s, eventId, guestId).map((m) => m.kind);

/** Upload a stamped event through the API; fails the test if the file is rejected. */
export async function upload(request: APIRequestContext, o: Parameters<typeof eventFile>[0]) {
  const res = await request.post("/api/upload", { multipart: { file: await eventFile(o) } });
  const j = await res.json();
  expect(j.ok, `${o.id}: ${JSON.stringify(j.errors)}`).toBe(true);
  return j as { ok: true; warnings: string[] };
}

/** Reply as a guest through the API (the same route the Mail reply box posts to). */
export async function reply(request: APIRequestContext, eventId: string, guestId: string, text: string) {
  const res = await request.post("/api/reply", { data: { eventId, guestId, text }, timeout: 60_000 });
  expect(res.status(), await res.text()).toBe(200);
}

/** Delete every event and upload row this run created, then prove none is left. */
export async function cleanup(baseURL: string) {
  const ctx = await pwRequest.newContext({ baseURL });
  try {
    for (let pass = 0; pass < 2; pass++) {
      const s = await getState(ctx);
      const ids = new Set<string>();
      for (const e of s.events) if (isOurs(e.event.event_id)) ids.add(e.event.event_id);
      for (const u of s.uploads) if (isOurs(u.event_id)) ids.add(u.event_id!);
      for (const m of s.messages) if (isOurs(m.event_id)) ids.add(m.event_id);
      for (const a of s.alerts) if (isOurs(a.event_id)) ids.add(a.event_id);
      for (const i of ids) await ctx.delete(`/api/events/${encodeURIComponent(i)}`);
    }
    const s = await getState(ctx);
    const left = [
      ...s.events.map((e) => e.event.event_id),
      ...s.uploads.map((u) => u.event_id),
      ...s.messages.map((m) => m.event_id),
      ...s.alerts.map((a) => a.event_id),
    ].filter(isOurs);
    if (left.length) throw new Error(`cleanup left rows behind: ${[...new Set(left)].join(", ")}`);
  } finally {
    await ctx.dispose();
  }
}
