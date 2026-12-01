import { q, type AlertRow, type EventRow, type GuestDb, type MessageRow } from "./db";
import { toSeatingGuests } from "./agent";
import { computeSeating, compareForSeating } from "./core/seating";
import { countDietary, type DietaryPerson } from "./core/dietary";
import { totalHeadcount } from "./core/headcount";
import type { SeatingLine } from "./core/types";

function guestStatus(ev: EventRow, g: GuestDb): string {
  if (ev.status === "closed" && g.final_status) return g.final_status;
  if (g.stopped || g.answer === "no") return "DECLINED";
  if (g.answer === "yes") return g.needs_host ? "HOLD (host review)" : "YES (seat decided at close)";
  if (g.replied) return g.clarification_sent ? "UNCLEAR (after clarification)" : "REPLIED (unclear)";
  return "NO REPLY YET";
}

export async function buildState() {
  const events = await q<EventRow>(`SELECT * FROM events ORDER BY started_at DESC`);
  const guests = await q<GuestDb>(`SELECT * FROM guests ORDER BY event_id, ord`);
  const alerts = await q<AlertRow>(`SELECT * FROM alerts ORDER BY id DESC`);
  const messages = await q<MessageRow>(`SELECT * FROM messages ORDER BY id`);
  const uploads = await q(`SELECT * FROM upload_log ORDER BY id DESC LIMIT 30`);
  const run = (await q<{ last_at: number; source: string | null }>(`SELECT last_at, source FROM scheduler_runs WHERE name='tick'`))[0];
  const scheduler = run ? { lastAt: Number(run.last_at), source: run.source ?? "unknown" } : null;

  const now = Date.now();
  const out = events.map((ev) => {
    const gs = guests.filter((g) => g.event_id === ev.event_id);
    let lines: SeatingLine[];
    let seatOrder: string[];
    if (ev.status === "closed") {
      lines = gs.map((g) => ({
        guest_id: g.guest_id, name: g.name,
        status: (g.final_status ?? "NO_REPLY") as SeatingLine["status"],
        seats: g.final_status === "ATTENDING" ? (g.final_seats ?? 0) : 0,
      }));
      // Seated guests in seating priority order (VIPs first, then reply order).
      const seated = new Set(lines.filter((l) => l.status === "ATTENDING").map((l) => l.guest_id));
      seatOrder = toSeatingGuests(gs.filter((g) => seated.has(g.guest_id))).sort(compareForSeating).map((g) => g.guest_id);
    } else {
      const r = computeSeating(toSeatingGuests(gs), ev.capacity);
      lines = r.lines;
      seatOrder = r.seatedOrder;
    }
    const seatsUsed = totalHeadcount(lines);
    let dietary = ev.final_dietary;
    if (!dietary || ev.status !== "closed") {
      const people: DietaryPerson[] = [];
      for (const l of lines) {
        if (l.status !== "ATTENDING") continue;
        const g = gs.find((x) => x.guest_id === l.guest_id)!;
        people.push({ own: g.dietary_own, plus_ones: g.dietary_pp, plus_one_count: l.seats - 1 });
      }
      dietary = countDietary(people);
    }
    const pending = alerts.filter((a) => a.event_id === ev.event_id && a.needs_decision && (a.status === "pending" || a.status === "held")).length;
    const count = (s: string) => lines.filter((l) => l.status === s).length;
    return {
      event: ev,
      msLeft: ev.status === "running" ? Math.max(0, ev.close_at - now) : 0,
      seatsUsed,
      counts: {
        invited: gs.length,
        replied: gs.filter((g) => g.replied).length,
        attending: count("ATTENDING"),
        waitlisted: count("WAITLISTED"),
        declined: count("DECLINED"),
        noReply: count("NO_REPLY"),
      },
      lines,
      seatOrder,
      dietary,
      isFinal: ev.status === "closed",
      pendingDecisions: pending,
      ready:
        ev.status !== "closed"
          ? "Not ready: the RSVP window is still open"
          : pending > 0
            ? `Ready to send (note: ${pending} host decision${pending === 1 ? "" : "s"} still pending and will not change this list)`
            : "Ready to send to the caterer",
      guests: gs.map((g) => ({
        guest_id: g.guest_id, name: g.name, email: g.email, vip: g.vip,
        status: guestStatus(ev, g),
        plus_ones: g.plus_ones, answered: g.answer,
        dietary_own: g.dietary_own, dietary_pp: g.dietary_pp,
        reminders_sent: g.reminders_sent, last_reply_at: g.last_reply_at,
        seats: g.final_seats,
      })),
    };
  });

  return { now, events: out, alerts, messages, uploads, scheduler };
}
