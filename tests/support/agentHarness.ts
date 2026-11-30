import { vi } from "vitest";
import { readFileSync } from "node:fs";
import { q, resetDbForTests, type GuestDb, type MessageRow, type AlertRow, type EventRow } from "@/lib/db";
import { handleUpload, processReply, tick, closeEvent } from "@/lib/agent";
import { makeXlsx, type Spec, type Row } from "../helpers";
import { installFakeGemini } from "./fakeFetch";

export const START = new Date("2026-12-01T10:00:00Z");

/** Call from beforeEach: fake Date only, scripted Gemini, empty database. */
export async function beforeEachAgent() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  installFakeGemini();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await resetDbForTests();
}

export function afterEachAgent() {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export const HEADER_G: Row = ["guest_id", "name", "email", "vip"];
export const HEADER_E: Row = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
export const HOST = "host@example.com";

/** Build guests G001..Gnnn; `vips` lists 1-based positions that are VIPs. */
export function roster(n: number, vips: number[] = []): Row[] {
  const rows: Row[] = [HEADER_G];
  for (let i = 1; i <= n; i++) {
    const id = `G${String(i).padStart(3, "0")}`;
    rows.push([id, `Guest ${String.fromCharCode(64 + i)}`, `${id.toLowerCase()}@example.com`, vips.includes(i) ? "Yes" : "No"]);
  }
  return rows;
}
export function eventRow(o: { id?: string; capacity?: number; gap?: number; window?: number; host?: string } = {}): Row[] {
  return [HEADER_E, [o.id ?? "EV-01", "Launch Dinner", o.capacity ?? 10, o.host ?? HOST, o.gap ?? 5, o.window ?? 30]];
}
export const emailOf = (guestId: string) => `${guestId.toLowerCase()}@example.com`;

export async function upload(spec: Spec, filename = "test.xlsx") {
  return handleUpload(await makeXlsx(spec), filename);
}
export async function uploadFile(path: string) {
  return handleUpload(readFileSync(path), path.split("/").pop()!);
}
export async function reply(eventId: string, guestId: string, text: string) {
  return processReply(eventId, guestId, text);
}
/** Move the clock forward and run one tick (no delivery). */
export async function advance(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * 60_000);
  return tick({ flush: false });
}
/** Advance in one-minute steps so every due reminder fires at its own time. */
export async function advanceStepwise(minutes: number) {
  for (let i = 0; i < minutes; i++) await advance(1);
}
export { closeEvent, tick };

export const outbox = (eventId: string) =>
  q<MessageRow>(`SELECT * FROM messages WHERE event_id=$1 AND direction='out' ORDER BY id`, [eventId]);
export const allOutbox = () => q<MessageRow>(`SELECT * FROM messages WHERE direction='out' ORDER BY id`);
export const mailTo = async (eventId: string, addr: string) => (await outbox(eventId)).filter((m) => m.to_addr === addr);
export const mailOfKind = async (eventId: string, kind: string) => (await outbox(eventId)).filter((m) => m.kind === kind);
export const guestsOf = (eventId: string) => q<GuestDb>(`SELECT * FROM guests WHERE event_id=$1 ORDER BY ord`, [eventId]);
export const alertsOf = (eventId: string) => q<AlertRow>(`SELECT * FROM alerts WHERE event_id=$1 ORDER BY id`, [eventId]);
export const eventOf = async (eventId: string) =>
  (await q<EventRow>(`SELECT * FROM events WHERE event_id=$1`, [eventId]))[0];
export const finalBody = async (eventId: string) => (await eventOf(eventId))?.final_body ?? null;

/** Parse "G001 | ATTENDING | 2" lines from a Final headcount body. */
export function parseLines(body: string): Record<string, { status: string; seats: number }> {
  const out: Record<string, { status: string; seats: number }> = {};
  for (const m of body.matchAll(/^(\S+) \| ([A-Z_]+) \| (\d+)$/gm)) out[m[1]] = { status: m[2], seats: Number(m[3]) };
  return out;
}
export function parseTotal(body: string): number {
  const m = body.match(/^Total headcount \(including plus-ones\): (\d+)$/m);
  if (!m) throw new Error("no total line in:\n" + body);
  return Number(m[1]);
}
