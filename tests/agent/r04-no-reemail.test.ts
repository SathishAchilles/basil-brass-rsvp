import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  beforeEachAgent, afterEachAgent, upload, outbox, roster, eventRow, reply, advanceStepwise, emailOf,
} from "../support/agentHarness";
import { q } from "@/lib/db";

// Case: "A guest who has declined is never emailed again, and neither is anyone who asks to be left alone."

async function mailToGuestAfter(guestId: string, afterId: number) {
  return (await outbox("EV-01")).filter((m) => m.to_addr === emailOf(guestId) && m.id > afterId);
}
async function lastMessageId() {
  const [{ id }] = await q<{ id: number }>(`SELECT coalesce(max(id),0)::int AS id FROM messages`);
  return id;
}

const NO_MORE = [
  ["declined", "Can't make it, sorry."],
  ["asked to be left alone", "Please stop emailing me."],
] as const;

describe("R04 never email a decliner again", () => {
  beforeEach(beforeEachAgent);
  afterEach(afterEachAgent);

  for (const [label, text] of NO_MORE) {
    it(`[R04] ${label}: no acknowledgement, reminder, seat or waitlist mail through close`, async () => {
      await upload({ guests: roster(3), event: eventRow({ gap: 5, window: 30, capacity: 2 }) });
      await reply("EV-01", "G002", "Yes, just me.");
      await reply("EV-01", "G003", "Yes, just me.");
      await reply("EV-01", "G001", text);
      const after = await lastMessageId();
      expect(await mailToGuestAfter("G001", after - 1), "not even an acknowledgement").toEqual([]);
      await advanceStepwise(31);
      expect(await mailToGuestAfter("G001", after - 1)).toEqual([]);
    });

    it(`[R04] ${label}: a later reply after close still sends them nothing`, async () => {
      await upload({ guests: roster(2), event: eventRow({ gap: 5, window: 30 }) });
      await reply("EV-01", "G001", text);
      await advanceStepwise(31);
      const after = await lastMessageId();
      await reply("EV-01", "G001", "Sorry, just realised I can come after all, just me.");
      expect(await mailToGuestAfter("G001", after)).toEqual([]);
    });
  }

  it("[R04] stop-contact after a yes also stops all further mail", async () => {
    await upload({ guests: roster(2), event: eventRow({ gap: 5, window: 30 }) });
    await reply("EV-01", "G001", "Yes, just me.");
    await reply("EV-01", "G001", "Please stop emailing me.");
    const after = await lastMessageId();
    await advanceStepwise(31);
    expect(await mailToGuestAfter("G001", after)).toEqual([]);
  });
});
