import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, roster, eventRow, reply, advanceStepwise, allOutbox, HOST, emailOf,
} from "../support/agentHarness";
import type { MessageRow } from "@/lib/db";

// Case: "Every email the system sends should start its subject with the event ID, for example [EV-01]"
// and "The system talks to guests and the host only. It never contacts the caterer."

const EXPECTED_KINDS = [
  "invitation", "reminder_1", "reminder_2", "clarification", "reply_received", "vip_escalation",
  "host_decision", "final_headcount", "seat_confirmed", "waitlist_notice",
];

/** One event that produces every kind of email the system can send, plus a rejected file. */
async function fullScenario(): Promise<MessageRow[]> {
  await upload({ guests: null, event: eventRow({ id: "EV-02" }) }); // rejected file -> host told
  await upload({ guests: roster(6, [1, 2]), event: eventRow({ capacity: 3, gap: 5, window: 30 }) });
  await reply("EV-01", "G001", "Yes, bringing 3 colleagues."); // VIP demand 4 > 3: over-capacity alert
  await reply("EV-01", "G003", "Maybe, depends on work."); // clarification
  await reply("EV-01", "G004", "Yes, 6 of us plus 5 cousins."); // over-4 host decision
  await reply("EV-01", "G005", "Yes, just me.");
  await reply("EV-01", "G006", "Yes, bringing 2 friends.");
  await advanceStepwise(31); // G002 (VIP) silent: reminders, heads-up, escalation; close
  await reply("EV-01", "G003", "Sorry, just realised I can come after all, just me."); // late reply
  return allOutbox();
}

describe("R10/R11 outbound sweep", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("the sweep scenario produces every kind of email", async () => {
    const out = await fullScenario();
    const kinds = new Set(out.map((m) => m.kind));
    for (const k of EXPECTED_KINDS) expect(kinds, k).toContain(k);
    expect(out.some((m) => m.kind === "file_rejected")).toBe(true);
  });

  it("[R10] every email the system sends starts its subject with the event ID", async () => {
    const out = await fullScenario();
    const bad = out
      .filter((m) => !m.subject.startsWith(`[${m.event_id}]`))
      .map((m) => `${m.kind}: "${m.subject}"`);
    expect(bad).toEqual([]);
  });

  it("[R11] every email goes to a guest on the roster or to the host, never anyone else", async () => {
    const out = await fullScenario();
    const allowed = new Set([HOST, ...["G001", "G002", "G003", "G004", "G005", "G006"].map(emailOf)]);
    const bad = out.filter((m) => !allowed.has(m.to_addr ?? "")).map((m) => `${m.kind} -> ${m.to_addr}`);
    expect(bad).toEqual([]);
  });
});
