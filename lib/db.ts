import { neon } from "@neondatabase/serverless";

type Row = Record<string, unknown>;

/** A database driver: run one parameterised query and return rows. */
interface Driver {
  query(text: string, params: unknown[]): Promise<Row[]>;
}

type PgliteLike = { query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }> };
const g = globalThis as typeof globalThis & { __bbPglite?: Promise<PgliteLike> };

const usePglite = () => process.env.DB_DRIVER === "pglite";
const usePostgres = () => process.env.DB_DRIVER === "postgres";

/** Postgres schema that holds this app's tables when DB_DRIVER=postgres (kept out of `public`). */
export function dbSchema(): string {
  const s = process.env.DB_SCHEMA || "basil_brass";
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) throw new Error(`DB_SCHEMA "${s}" is not a valid schema name`);
  return s;
}

/** In-process Postgres for tests and offline runs (DB_DRIVER=pglite). One instance per process. */
function pgliteDriver(): Driver {
  g.__bbPglite ??= import("@electric-sql/pglite").then((m) => new m.PGlite() as unknown as PgliteLike);
  return {
    async query(text, params) {
      const db = await g.__bbPglite!;
      return (await db.query(text, params)).rows as Row[];
    },
  };
}

let _neon: ReturnType<typeof neon> | null = null;
function neonDriver(): Driver {
  return {
    async query(text, params) {
      if (!_neon) {
        const url = process.env.DATABASE_URL;
        if (!url) throw new Error("DATABASE_URL is not set");
        _neon = neon(url);
      }
      return (await _neon.query(text, params)) as unknown as Row[];
    },
  };
}

type PgSql = {
  begin<T>(fn: (tx: { unsafe(text: string, params?: unknown[]): Promise<unknown[]> }) => Promise<T>): Promise<T>;
  end(): Promise<void>;
};
const gp = globalThis as typeof globalThis & { __bbPg?: Promise<PgSql> };

/**
 * Any Postgres over TCP (DB_DRIVER=postgres), e.g. Supabase through its transaction pooler.
 * Prepared statements are off for the pooler, and every query runs in a short transaction that
 * pins search_path to this app's schema, so the tables never land in `public`.
 */
function postgresDriver(): Driver {
  gp.__bbPg ??= import("postgres").then((m) => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    return m.default(url, {
      prepare: false,
      max: 3,
      idle_timeout: 20,
      connect_timeout: 15,
      // The app passes JSON columns as JSON text (the same as for Neon and PGlite). The driver's default
      // would JSON.stringify that text again and store a JSON string instead of an object.
      types: {
        json: {
          to: 114,
          from: [114, 3802],
          serialize: (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x)),
          parse: (x: string) => JSON.parse(x),
        },
      },
    }) as unknown as PgSql;
  });
  const schema = dbSchema();
  return {
    async query(text, params) {
      const sql = await gp.__bbPg!;
      return sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO "${schema}"`);
        return [...(await tx.unsafe(text, params))] as Row[];
      });
    },
  };
}

/** Tests only: close the TCP pool so a test process can exit. */
export async function closeDbForTests(): Promise<void> {
  if (gp.__bbPg) await (await gp.__bbPg).end();
  gp.__bbPg = undefined;
  schemaReady = null;
}

function client(): Driver {
  if (usePglite()) return pgliteDriver();
  if (usePostgres()) return postgresDriver();
  return neonDriver();
}

/** Run one parameterised query and return rows. */
export async function q<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  await ensureSchema();
  return (await client().query(text, params)) as unknown as T[];
}

async function rawQ(text: string) {
  return client().query(text, []);
}

/** Tests only: empty every table. Refuses to run except in-process or in a schema whose name ends in "_test". */
export async function resetDbForTests(): Promise<void> {
  if (!usePglite() && !(usePostgres() && dbSchema().endsWith("_test")))
    throw new Error("resetDbForTests only runs with DB_DRIVER=pglite, or DB_DRIVER=postgres with a DB_SCHEMA ending in _test");
  await ensureSchema();
  await rawQ(`TRUNCATE events, guests, messages, alerts, upload_log, inbound_seen, scheduler_runs RESTART IDENTITY`);
}

let schemaReady: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const stmts = [
        ...(usePostgres() ? [`CREATE SCHEMA IF NOT EXISTS "${dbSchema()}"`] : []),
        `CREATE TABLE IF NOT EXISTS events (
          event_id text PRIMARY KEY,
          event_name text NOT NULL,
          capacity int NOT NULL,
          host_email text NOT NULL,
          gap_min int NOT NULL,
          window_min int NOT NULL,
          status text NOT NULL DEFAULT 'running',
          started_at float8 NOT NULL,
          close_at float8 NOT NULL,
          closed_at float8,
          vip_over_alerted boolean NOT NULL DEFAULT false,
          final_body text,
          final_dietary jsonb,
          warnings jsonb NOT NULL DEFAULT '[]'
        )`,
        `CREATE TABLE IF NOT EXISTS guests (
          event_id text NOT NULL,
          guest_id text NOT NULL,
          ord int NOT NULL,
          name text NOT NULL,
          email text NOT NULL,
          vip boolean NOT NULL,
          answer text NOT NULL DEFAULT 'none',
          stopped boolean NOT NULL DEFAULT false,
          replied boolean NOT NULL DEFAULT false,
          plus_ones int NOT NULL DEFAULT 0,
          plus_basis text,
          dietary_own text,
          dietary_pp text,
          needs_host boolean NOT NULL DEFAULT false,
          host_declined boolean NOT NULL DEFAULT false,
          clear_at float8,
          last_reply_at float8,
          reminders_sent int NOT NULL DEFAULT 0,
          reminder1_at float8,
          last_chase_at float8,
          clarification_sent boolean NOT NULL DEFAULT false,
          vip_silence_alerted boolean NOT NULL DEFAULT false,
          vip_noreply_escalated boolean NOT NULL DEFAULT false,
          vip_unclear_escalated boolean NOT NULL DEFAULT false,
          final_status text,
          final_seats int,
          PRIMARY KEY (event_id, guest_id)
        )`,
        `CREATE TABLE IF NOT EXISTS messages (
          id serial PRIMARY KEY,
          event_id text NOT NULL,
          guest_id text,
          direction text NOT NULL,
          kind text NOT NULL,
          to_addr text,
          from_addr text,
          subject text NOT NULL,
          body text NOT NULL,
          created_at float8 NOT NULL,
          reading jsonb,
          delivery text NOT NULL DEFAULT 'queued',
          delivery_note text
        )`,
        `CREATE INDEX IF NOT EXISTS messages_event ON messages (event_id, id)`,
        // Gmail ids, added after the first deploy: ALTER so existing databases pick them up.
        `ALTER TABLE messages ADD COLUMN IF NOT EXISTS ext_id text`,
        `ALTER TABLE messages ADD COLUMN IF NOT EXISTS ext_thread_id text`,
        `ALTER TABLE messages ADD COLUMN IF NOT EXISTS rfc_id text`,
        `CREATE INDEX IF NOT EXISTS messages_thread ON messages (ext_thread_id)`,
        // One row per inbox message the agent has looked at, so a reply is never processed twice.
        `CREATE TABLE IF NOT EXISTS inbound_seen (
          ext_id text PRIMARY KEY,
          seen_at float8 NOT NULL,
          event_id text,
          guest_id text,
          outcome text NOT NULL
        )`,
        `ALTER TABLE inbound_seen ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 1`,
        // When the scheduler last ran a tick, and who called it (pg_cron, local, test).
        `CREATE TABLE IF NOT EXISTS scheduler_runs (
          name text PRIMARY KEY,
          last_at float8 NOT NULL,
          source text,
          detail jsonb
        )`,
        `CREATE TABLE IF NOT EXISTS alerts (
          id serial PRIMARY KEY,
          event_id text NOT NULL,
          guest_id text,
          type text NOT NULL,
          title text NOT NULL,
          detail text NOT NULL,
          status text NOT NULL DEFAULT 'pending',
          created_at float8 NOT NULL,
          resolved_at float8,
          needs_decision boolean NOT NULL DEFAULT true,
          payload jsonb
        )`,
        `CREATE TABLE IF NOT EXISTS upload_log (
          id serial PRIMARY KEY,
          created_at float8 NOT NULL,
          filename text,
          event_id text,
          ok boolean NOT NULL,
          errors jsonb NOT NULL DEFAULT '[]',
          warnings jsonb NOT NULL DEFAULT '[]',
          host_notified boolean NOT NULL DEFAULT false
        )`,
      ];
      if (usePostgres()) {
        // Row-level security on, no policies: only the server's own role reaches these tables.
        for (const t of ["events", "guests", "messages", "alerts", "upload_log", "inbound_seen", "scheduler_runs"]) stmts.push(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      }
      for (const s of stmts) await rawQ(s);
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

export interface EventRow {
  event_id: string;
  event_name: string;
  capacity: number;
  host_email: string;
  gap_min: number;
  window_min: number;
  status: "running" | "closed";
  started_at: number;
  close_at: number;
  closed_at: number | null;
  vip_over_alerted: boolean;
  final_body: string | null;
  final_dietary: Record<string, number> | null;
  warnings: string[];
}

export interface GuestDb {
  event_id: string;
  guest_id: string;
  ord: number;
  name: string;
  email: string;
  vip: boolean;
  answer: "none" | "yes" | "no";
  stopped: boolean;
  replied: boolean;
  plus_ones: number;
  plus_basis: string | null;
  dietary_own: string | null;
  dietary_pp: string | null;
  needs_host: boolean;
  host_declined: boolean;
  clear_at: number | null;
  last_reply_at: number | null;
  reminders_sent: number;
  reminder1_at: number | null;
  last_chase_at: number | null;
  clarification_sent: boolean;
  vip_silence_alerted: boolean;
  vip_noreply_escalated: boolean;
  vip_unclear_escalated: boolean;
  final_status: string | null;
  final_seats: number | null;
}

export interface MessageRow {
  id: number;
  event_id: string;
  guest_id: string | null;
  direction: "out" | "in";
  kind: string;
  to_addr: string | null;
  from_addr: string | null;
  subject: string;
  body: string;
  created_at: number;
  reading: unknown;
  delivery: string;
  delivery_note: string | null;
  ext_id?: string | null;
  ext_thread_id?: string | null;
  rfc_id?: string | null;
}

export interface AlertRow {
  id: number;
  event_id: string;
  guest_id: string | null;
  type: string;
  title: string;
  detail: string;
  status: "pending" | "accepted" | "declined" | "held" | "info";
  created_at: number;
  resolved_at: number | null;
  needs_decision: boolean;
  payload: Record<string, unknown> | null;
}
