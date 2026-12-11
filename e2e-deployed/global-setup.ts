import { request as pwRequest, type FullConfig } from "@playwright/test";
import { getState, id, msgsOf, reply, SCHED, upload } from "./prod";

// Runs once before any spec.
// 1. Safety: prove the deployment stores mail instead of sending it. If any message is actually
//    delivered, the run stops here, before it creates more mail.
// 2. Starts the scheduled events. Production has no clock control (the test route answers 404), so
//    reminders and the close run on real time, driven by pg_cron every 30 s. Creating them first
//    lets their clocks run while the other specs do; scheduled.spec.ts checks them last.
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL!;
  const ctx = await pwRequest.newContext({ baseURL });
  try {
    const probe = id("PROBE");
    await upload(ctx, { id: probe, name: "Mail Safety Probe", capacity: 2, guests: 1, gap: 60, window: 120 });
    let deliveries: string[] = [];
    for (let i = 0; i < 30; i++) {
      deliveries = msgsOf(await getState(ctx), probe).filter((m) => m.direction === "out").map((m) => m.delivery);
      if (deliveries.length && deliveries.every((d) => d !== "queued" && d !== "sending")) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    await ctx.delete(`/api/events/${probe}`);
    if (!deliveries.length || deliveries.some((d) => d === "sent")) {
      throw new Error(`Mail safety check failed: probe invitation delivery = ${JSON.stringify(deliveries)}. This deployment may send real email; not running the suite.`);
    }

    if (process.env.SKIP_SCHEDULED === "1") return;
    // Scheduled events. Guests are G001.. (see e2e/helpers eventFile for names).
    await upload(ctx, { id: SCHED.main, name: "Scheduler Supper", capacity: 4, guests: 8, vips: [1], gap: 1, window: 3 });
    await upload(ctx, { id: SCHED.short, name: "Short Window", capacity: 4, guests: 1, gap: 1, window: 2 });
    await upload(ctx, { id: SCHED.vipcap, name: "VIP Crush", capacity: 2, guests: 3, vips: [1, 2, 3], gap: 1, window: 3 });
    // G001 (VIP) and G002 stay silent. Seating order is the order of clear replies.
    await reply(ctx, SCHED.main, "G003", "Yes, coming with my wife."); // 2 seats
    await reply(ctx, SCHED.main, "G004", "Yes, bringing 2 friends."); // 3 seats: only 2 left, waitlisted
    await reply(ctx, SCHED.main, "G005", "Sorry, I can't make it."); // declined
    await reply(ctx, SCHED.main, "G006", "Yes, just me."); // 1 seat
    await reply(ctx, SCHED.main, "G007", "Maybe, depends on work."); // one clarification...
    await reply(ctx, SCHED.main, "G007", "Hmm, what's the dress code?"); // ...still unclear: not attending
    await reply(ctx, SCHED.main, "G008", "Yes, bringing my brother."); // changes mind:
    await reply(ctx, SCHED.main, "G008", "Sorry, plans changed, I can't come after all."); // declined
    for (const g of ["G001", "G002", "G003"]) await reply(ctx, SCHED.vipcap, g, "Yes, coming with my wife.");
  } finally {
    await ctx.dispose();
  }
}
