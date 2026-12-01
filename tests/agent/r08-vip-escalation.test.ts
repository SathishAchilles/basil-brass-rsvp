import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, roster, eventRow, reply, advanceStepwise, finalBody, parseLines, parseTotal,
  mailTo, HOST, closeEvent, outbox,
} from "../support/agentHarness";

// Case: "If a VIP hasn't replied by the time the window closes, that is the host's call: the VIP
// isn't counted in the headcount, and the host should hear about it straight away." /
// "A VIP who hasn't replied is flagged to the host in a separate email with the subject ESCALATION [G004]."

describe("R08 silent VIP escalation", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R08] a VIP with no reply at close is not counted in the headcount", async () => {
    await upload({ guests: roster(4, [3]), event: eventRow({ capacity: 10 }) });
    await reply("EV-01", "G001", "Yes, coming with my wife.");
    await reply("EV-01", "G002", "Yes, just me.");
    await advanceStepwise(31);
    const body = (await finalBody("EV-01"))!;
    const l = parseLines(body);
    expect(l.G003.seats).toBe(0);
    expect(l.G003.status).not.toBe("ATTENDING");
    expect(parseTotal(body)).toBe(3);
  });

  it("[R08] the host gets a separate ESCALATION [Gxxx] email at close, once", async () => {
    await upload({ guests: roster(4, [3]), event: eventRow({ capacity: 10 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    await advanceStepwise(29);
    expect((await mailTo("EV-01", HOST)).filter((m) => m.subject.includes("ESCALATION"))).toHaveLength(0);
    await advanceStepwise(5);
    const host = await mailTo("EV-01", HOST);
    const esc = host.filter((m) => m.subject.includes("ESCALATION [G003]"));
    expect(esc).toHaveLength(1);
    const final = host.filter((m) => m.kind === "final_headcount");
    expect(final).toHaveLength(1);
    expect(esc[0].id).not.toBe(final[0].id);
    // "straight away": raised by the same close that produced the Final headcount.
    expect(Math.abs(esc[0].created_at - final[0].created_at)).toBeLessThan(60_000);
    expect(host.some((m) => m.subject.includes("ESCALATION [G001]"))).toBe(false);
  });

  it("[R08] a VIP who replied is not escalated for silence", async () => {
    await upload({ guests: roster(2, [1, 2]), event: eventRow({ capacity: 10 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    await reply("EV-01", "G002", "Can't make it, sorry.");
    await advanceStepwise(31);
    expect((await mailTo("EV-01", HOST)).filter((m) => m.subject.includes("ESCALATION"))).toHaveLength(0);
  });
});

describe("host emails point at the dashboard as it is", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  it("[R08] the escalation and decision emails name Needs attention, not a tab that no longer exists", async () => {
    await upload({ guests: roster(2, [1]), event: eventRow({ window: 10, gap: 5 }) });
    await reply("EV-01", "G002", "Yes, 6 of us plus 5 cousins."); // over 4: a host decision email
    await closeEvent("EV-01");
    const host = (await outbox("EV-01")).filter((m) => m.guest_id === null);
    const decision = host.filter((m) => /ESCALATION|decision/i.test(m.subject));
    expect(decision.length).toBeGreaterThanOrEqual(2);
    for (const m of decision) {
      expect(m.body).toContain("Needs attention");
      expect(m.body).not.toMatch(/Host alerts tab/);
    }
  });
});
