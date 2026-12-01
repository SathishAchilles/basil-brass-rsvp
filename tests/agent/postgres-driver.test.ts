import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { makeXlsx } from "../helpers";
import { installFakeGemini } from "../support/fakeFetch";
import { FakeGmail, useFakeGmailEnv, clearGmailEnv } from "../support/fakeGmail";

// Runs only when TEST_PG_URL points at a real Postgres (e.g. Supabase's transaction pooler).
// Everything happens in the throwaway schema basil_brass_test, which is dropped afterwards.
const url = process.env.TEST_PG_URL;

describe.skipIf(!url)("Postgres driver against a real database", () => {
  let db: typeof import("@/lib/db");
  let agent: typeof import("@/lib/agent");

  beforeAll(async () => {
    process.env.DB_DRIVER = "postgres";
    process.env.DATABASE_URL = url;
    process.env.DB_SCHEMA = "basil_brass_test";
    vi.resetModules();
    installFakeGemini();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db = await import("@/lib/db");
    agent = await import("@/lib/agent");
    await db.resetDbForTests();
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await db.q(`DROP SCHEMA IF EXISTS basil_brass_test CASCADE`);
      await db.closeDbForTests();
    }
    process.env.DB_DRIVER = "pglite";
    delete process.env.DATABASE_URL;
    delete process.env.DB_SCHEMA;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }, 60_000);

  it("creates its tables in its own schema with row-level security on, never in public", async () => {
    const rows = await db.q<{ table_schema: string; table_name: string }>(
      `SELECT table_schema, table_name FROM information_schema.tables WHERE table_name IN ('events','guests','messages','alerts','upload_log') AND table_schema IN ('basil_brass_test','public')`,
    );
    expect(rows.filter((r) => r.table_schema === "basil_brass_test").map((r) => r.table_name).sort()).toEqual(["alerts", "events", "guests", "messages", "upload_log"]);
    const rls = await db.q<{ relname: string; relrowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'basil_brass_test' AND c.relkind = 'r'`,
    );
    expect(rls.every((r) => r.relrowsecurity)).toBe(true);
  }, 60_000);

  it("runs a whole event: upload, replies, close, one Final headcount and a VIP escalation", async () => {
    const buf = await makeXlsx({
      guests: [["guest_id", "name", "email", "vip"], ["G001", "Asha Rao", "asha@example.com", "No"], ["G002", "Bilal Khan", "bilal@example.com", "No"], ["G003", "Chitra Iyer", "chitra@example.com", "Yes"]],
      event: [["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"], ["EV-PG", "Driver Check", 10, "host@example.com", 5, 30]],
    });
    const up = await agent.handleUpload(buf, "pg.xlsx");
    expect(up.ok).toBe(true);
    await agent.processReply("EV-PG", "G001", "Yes, coming with my wife.");
    await agent.processReply("EV-PG", "G002", "Can't make it, sorry.");
    await db.q(`UPDATE events SET close_at=$2 WHERE event_id=$1`, ["EV-PG", Date.now() - 1000]);
    await Promise.all([agent.closeEvent("EV-PG"), agent.closeEvent("EV-PG")]);
    const finals = await db.q<{ subject: string; body: string }>(`SELECT subject, body FROM messages WHERE event_id='EV-PG' AND kind='final_headcount'`);
    expect(finals).toHaveLength(1);
    expect(finals[0].subject).toBe("[EV-PG] Final headcount");
    expect(finals[0].body).toContain("G001 | ATTENDING | 2");
    expect(finals[0].body).toContain("G003 | NO_REPLY | 0");
    expect(finals[0].body).toContain("Total headcount (including plus-ones): 2");
    const esc = await db.q<{ subject: string }>(`SELECT subject FROM messages WHERE event_id='EV-PG' AND subject LIKE '%ESCALATION%'`);
    expect(esc.map((m) => m.subject)).toEqual(["[EV-PG] ESCALATION [G003]"]);
  }, 120_000);

  it("stores JSON columns as JSON objects and arrays, not as JSON-encoded strings", async () => {
    const replies = await db.q<{ reading: unknown; kind: string }>(`SELECT reading, jsonb_typeof(reading) AS kind FROM messages WHERE event_id='EV-PG' AND direction='in' ORDER BY id`);
    expect(replies.length).toBeGreaterThan(0);
    for (const r of replies) {
      expect(r.kind).toBe("object");
      expect((r.reading as { status: string }).status).toMatch(/^(yes|no)$/);
    }
    const ev = await db.q<{ warnings: unknown; final_dietary: unknown; w: string; d: string }>(`SELECT warnings, final_dietary, jsonb_typeof(warnings) AS w, jsonb_typeof(final_dietary) AS d FROM events WHERE event_id='EV-PG'`);
    expect(ev[0].w).toBe("array");
    expect(Array.isArray(ev[0].warnings)).toBe(true);
    expect(ev[0].d).toBe("object");
    const log = await db.q<{ t: string }>(`SELECT jsonb_typeof(errors) AS t FROM upload_log`);
    expect(log.every((l) => l.t === "array")).toBe(true);
  }, 120_000);

  it("Gmail driver: the new columns exist on an upgraded database, mail is sent and an emailed reply is read once", async () => {
    const gmail = new FakeGmail();
    installFakeGemini(gmail.handler);
    useFakeGmailEnv();
    try {
      const buf = await makeXlsx({
        guests: [["guest_id", "name", "email", "vip"], ["G001", "Asha Rao", "asha@example.com", "No"]],
        event: [["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"], ["EV-GM", "Gmail Check", 10, "host@example.com", 5, 30]],
      });
      expect((await agent.handleUpload(buf, "gm.xlsx")).ok).toBe(true);
      const email = await import("@/lib/email");
      // Earlier tests left mail queued; set it aside so only this event is sent.
      await db.q(`UPDATE messages SET delivery='not_delivered' WHERE event_id <> 'EV-GM' AND delivery='queued'`);
      await email.flushOutbox(20_000);
      const [out] = await db.q<{ ext_thread_id: string; rfc_id: string; delivery: string; delivery_note: string }>(`SELECT ext_thread_id, rfc_id, delivery, delivery_note FROM messages WHERE event_id='EV-GM' AND direction='out'`);
      expect(out).toMatchObject({ delivery: "sent" });
      expect(out.ext_thread_id).toBeTruthy();
      gmail.reply({ to: gmail.sentFor("G001")[0], from: "me@gmail.test", text: "Yes, just me." });
      expect(await agent.pollInbox()).toEqual({ checked: 1, processed: 1 });
      expect(await agent.pollInbox()).toEqual({ checked: 0, processed: 0 });
      const [g] = await db.q<{ answer: string }>(`SELECT answer FROM guests WHERE event_id='EV-GM'`);
      expect(g.answer).toBe("yes");
    } finally {
      clearGmailEnv();
    }
  }, 120_000);
});
