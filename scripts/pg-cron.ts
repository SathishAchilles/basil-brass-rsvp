// Backend scheduler for production: a pg_cron job in the Supabase database calls /api/tick
// through pg_net every 30 seconds. The tick URL and the bearer secret live in Supabase Vault,
// so neither appears in the job text or in cron.job.
//
//   DATABASE_URL=... TICK_URL=https://<app>/api/tick CRON_SECRET=... npx tsx scripts/pg-cron.ts install
//   DATABASE_URL=... npx tsx scripts/pg-cron.ts status
//   DATABASE_URL=... npx tsx scripts/pg-cron.ts remove
//
// install is idempotent: it updates the Vault secrets and re-schedules the job by name.
// Needs the pg_cron (1.5+, for second-level schedules), pg_net and supabase_vault extensions.
import postgres from "postgres";

export const JOB = "basil-brass-tick";
export const URL_SECRET = "basil_brass_tick_url";
export const AUTH_SECRET = "basil_brass_cron_secret";
export const SCHEDULE = process.env.TICK_SCHEDULE || "30 seconds";

/** The SQL the job runs. Reads both values from Vault at run time. */
export const JOB_SQL = `SELECT net.http_post(
  url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = '${URL_SECRET}'),
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = '${AUTH_SECRET}'),
    'x-tick-source', 'pg_cron'
  ),
  body := '{}'::jsonb,
  timeout_milliseconds := 55000
)`;

type Sql = ReturnType<typeof postgres>;

async function upsertSecret(sql: Sql, name: string, value: string, description: string) {
  const [row] = await sql`SELECT id FROM vault.secrets WHERE name = ${name}`;
  if (row) await sql`SELECT vault.update_secret(${row.id}::uuid, ${value}, ${name}, ${description})`;
  else await sql`SELECT vault.create_secret(${value}, ${name}, ${description})`;
}

async function install(sql: Sql) {
  const url = process.env.TICK_URL ?? "";
  const secret = process.env.CRON_SECRET ?? "";
  if (!/^https:\/\/[^\s]+\/api\/tick$/.test(url)) throw new Error("TICK_URL must be https://<host>/api/tick");
  if (secret.length < 32) throw new Error("CRON_SECRET must be at least 32 characters");
  await upsertSecret(sql, URL_SECRET, url, "Basil & Brass: /api/tick URL for the pg_cron scheduler");
  await upsertSecret(sql, AUTH_SECRET, secret, "Basil & Brass: bearer secret for /api/tick");
  const [{ jobid }] = await sql`SELECT cron.schedule(${JOB}, ${SCHEDULE}, ${JOB_SQL}) AS jobid`;
  console.log(`scheduled ${JOB} (job ${jobid}) every ${SCHEDULE} -> ${new URL(url).host}`);
}

async function status(sql: Sql) {
  const jobs = await sql`SELECT jobid, schedule, active FROM cron.job WHERE jobname = ${JOB}`;
  if (!jobs.length) return console.log(`${JOB}: not scheduled`);
  console.log(`${JOB}: job ${jobs[0].jobid}, every ${jobs[0].schedule}, ${jobs[0].active ? "active" : "PAUSED"}`);
  const runs = await sql`SELECT status, start_time, return_message FROM cron.job_run_details
                         WHERE jobid = ${jobs[0].jobid} ORDER BY start_time DESC LIMIT 5`;
  for (const r of runs) console.log(`  ${new Date(r.start_time).toISOString()}  ${r.status}  ${String(r.return_message ?? "").slice(0, 60)}`);
  const schema = process.env.DB_SCHEMA || "basil_brass";
  const beat = await sql.unsafe(`SELECT last_at, source FROM "${schema}".scheduler_runs WHERE name = 'tick'`).catch(() => []);
  if (beat.length) console.log(`  app heartbeat: last tick ${Math.round((Date.now() - Number(beat[0].last_at)) / 1000)}s ago from ${beat[0].source}`);
}

async function remove(sql: Sql) {
  const jobs = await sql`SELECT jobid FROM cron.job WHERE jobname = ${JOB}`;
  if (jobs.length) await sql`SELECT cron.unschedule(${JOB})`;
  await sql`DELETE FROM vault.secrets WHERE name IN (${URL_SECRET}, ${AUTH_SECRET})`;
  console.log(jobs.length ? `unscheduled ${JOB} and removed its Vault secrets` : `${JOB} was not scheduled; Vault secrets removed if present`);
}

async function main() {
  const cmd = process.argv[2];
  if (!["install", "status", "remove"].includes(cmd ?? "")) {
    console.error("usage: tsx scripts/pg-cron.ts install|status|remove");
    process.exit(2);
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
  try {
    if (cmd === "install") await install(sql);
    else if (cmd === "status") await status(sql);
    else await remove(sql);
  } finally {
    await sql.end();
  }
}

if (process.argv[1]?.endsWith("pg-cron.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
