// Run the browser test suite against any deployment of the RSVP agent, then let Claude Code reason
// about whatever failed.
//
//   npm run test:url -- <url> [options]
//
//   --headed            show the browser while it runs
//   --chromium          use Playwright's bundled Chromium instead of the installed Google Chrome
//   --quick             skip the real-time scheduler checks (saves about 4 minutes)
//   --grep <text>       run only tests whose title contains <text>
//   --no-ai             skip the Claude triage step
//   --ai-always         ask Claude for a health summary even when everything passes
//   --model <name>      model for the triage step (default: the Claude Code default)
//
// Steps: 1. preflight the URL (reachable, is this app, is the test clock off, is the scheduler alive)
//        2. run e2e-deployed/ in Chrome (stamped data, mail-safety gate, cleanup in teardown)
//        3. build a failure digest: error, page snapshot, the spec lines that failed
//        4. `claude -p` (read-only tools) classifies each failure: APP BUG, TEST BUG, FLAKY or
//           ENVIRONMENT, with evidence and the next step, and gives a verdict on the deployment.
// Everything lands in test-runs/<stamp>/ (report.md, triage.md, results.json, html/).

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

type Opts = { url: string; headed: boolean; chromium: boolean; quick: boolean; grep?: string; ai: boolean; aiAlways: boolean; model?: string };

function parseArgs(argv: string[]): Opts {
  const o: Partial<Opts> = { headed: false, chromium: false, quick: false, ai: true, aiAlways: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--headed") o.headed = true;
    else if (a === "--chromium") o.chromium = true;
    else if (a === "--quick") o.quick = true;
    else if (a === "--no-ai") o.ai = false;
    else if (a === "--ai-always") o.aiAlways = true;
    else if (a === "--grep") o.grep = argv[++i];
    else if (a === "--model") o.model = argv[++i];
    else if (a === "-h" || a === "--help") usage(0);
    else if (!a.startsWith("--") && !o.url) o.url = a;
    else usage(1, `unknown option ${a}`);
  }
  if (!o.url) usage(1, "a URL is required");
  let u: URL;
  try {
    u = new URL(o.url!.includes("://") ? o.url! : `https://${o.url}`);
  } catch {
    usage(1, `not a URL: ${o.url}`);
  }
  o.url = u!.origin;
  return o as Opts;
}

function usage(code: number, msg?: string): never {
  if (msg) console.error(`error: ${msg}\n`);
  const head = fs.readFileSync(import.meta.filename, "utf8").split("\n").filter((l) => l.startsWith("//")).slice(0, 14);
  console.log(head.map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(code);
}

// ------------------------------------------------------------------ 1. preflight
type Check = { name: string; ok: boolean; detail: string; fatal?: boolean };

async function preflight(url: string): Promise<Check[]> {
  const checks: Check[] = [];
  const get = async (p: string, init?: RequestInit) => {
    const ctl = AbortSignal.timeout(20_000);
    const headers: Record<string, string> = { ...(init?.headers as Record<string, string>) };
    if (process.env.VERCEL_BYPASS) headers["x-vercel-protection-bypass"] = process.env.VERCEL_BYPASS;
    return fetch(url + p, { ...init, headers, signal: ctl, redirect: "manual" });
  };
  try {
    const r = await get("/");
    const protectedPage = r.status === 401 || (r.status >= 300 && r.status < 400 && (r.headers.get("location") ?? "").includes("vercel.com/login"));
    checks.push({
      name: "reachable",
      ok: r.status === 200,
      fatal: r.status !== 200,
      detail: protectedPage ? `HTTP ${r.status}: the deployment is behind Vercel login. Set VERCEL_BYPASS to a protection-bypass secret.` : `HTTP ${r.status}`,
    });
    if (r.status !== 200) return checks;
  } catch (e) {
    checks.push({ name: "reachable", ok: false, fatal: true, detail: String(e instanceof Error ? e.message : e) });
    return checks;
  }
  let state: { events?: unknown[]; scheduler?: { lastAt: number; source: string } | null; now?: number } | null = null;
  try {
    const r = await get("/api/state");
    state = r.ok ? await r.json() : null;
    // Older builds have no scheduler heartbeat; events + messages is enough to know it is this app.
    const looks = !!state && Array.isArray(state.events) && Array.isArray((state as { messages?: unknown }).messages);
    checks.push({ name: "is the RSVP agent", ok: looks, fatal: !looks, detail: looks ? `/api/state answers; ${state!.events!.length} event(s) live` : `/api/state HTTP ${r.status}: not this app` });
    if (!looks) return checks;
  } catch (e) {
    checks.push({ name: "is the RSVP agent", ok: false, fatal: true, detail: String(e) });
    return checks;
  }
  const adv = await get("/api/test/advance", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ eventId: "EV-PREFLIGHT-NONE", minutes: 1 }) });
  checks.push({
    name: "test clock is off",
    ok: adv.status === 404,
    detail: adv.status === 404 ? "404, as on production" : `HTTP ${adv.status}: test routes are on (a dev or test build); the suite still runs, but the smoke check for this will fail`,
  });
  const s = state!.scheduler;
  const age = s && state!.now ? Math.round((state!.now - s.lastAt) / 1000) : null;
  checks.push({
    name: "scheduler alive",
    ok: age !== null && age < 120,
    detail: !("scheduler" in state!) ? "this build reports no scheduler heartbeat (older version): heartbeat checks will fail; reminders may still run" : age === null ? "never ran: the scheduled tests will time out" : `last tick ${age}s ago by ${s!.source}${age >= 120 ? " (stale: scheduled tests will fail)" : ""}`,
  });
  return checks;
}

// ------------------------------------------------------------------ 2. run Playwright
function runSuite(o: Opts, dir: string): Promise<number> {
  const args = ["playwright", "test", "-c", "playwright.deployed.config.ts"];
  if (o.grep) args.push("--grep", o.grep);
  const env = {
    ...process.env,
    DEPLOY_URL: o.url,
    PW_JSON_OUT: path.join(dir, "results.json"),
    PW_HTML_OUT: path.join(dir, "html"),
    PW_OUTPUT_DIR: path.join(dir, "artifacts"),
    PW_CHANNEL: o.chromium ? "" : "chrome",
    PW_HEADED: o.headed ? "1" : "0",
    SKIP_SCHEDULED: o.quick ? "1" : "0",
  };
  return new Promise((resolve) => {
    const p = spawn("npx", args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    const log = fs.createWriteStream(path.join(dir, "run.log"));
    p.stdout.on("data", (b) => (process.stdout.write(b), log.write(b)));
    p.stderr.on("data", (b) => (process.stderr.write(b), log.write(b)));
    p.on("close", (code) => (log.end(), resolve(code ?? 1)));
  });
}

// ------------------------------------------------------------------ 3. digest
type PwResult = { status: string; duration: number; retry: number; error?: { message?: string; stack?: string }; errors?: { message?: string }[]; attachments?: { name: string; path?: string }[] };
type PwTest = { expectedStatus: string; status: string; results: PwResult[]; annotations?: { type: string; description?: string }[] };
type PwSpec = { title: string; file: string; line: number; tests: PwTest[] };
type PwSuite = { title: string; file?: string; specs?: PwSpec[]; suites?: PwSuite[] };
type Row = { file: string; line: number; title: string; outcome: "passed" | "failed" | "skipped" | "flaky" | "expected-fail"; ms: number; error?: string; snapshot?: string; note?: string };

const strip = (s = "") => s.replace(/\u001b\[[0-9;]*m/g, "");

function collect(json: { suites: PwSuite[]; stats?: Record<string, number>; errors?: { message?: string }[] }): Row[] {
  const rows: Row[] = [];
  const walk = (s: PwSuite, trail: string[]) => {
    const t = s.file && s.title === s.file ? trail : [...trail, s.title].filter(Boolean);
    for (const sp of s.specs ?? []) {
      for (const tst of sp.tests) {
        const last = tst.results.at(-1);
        const outcome: Row["outcome"] =
          tst.status === "skipped" ? "skipped" : tst.status === "flaky" ? "flaky" : tst.status === "expected" ? (tst.expectedStatus === "failed" ? "expected-fail" : "passed") : "failed";
        const row: Row = { file: sp.file, line: sp.line, title: [...t, sp.title].join(" › "), outcome, ms: last?.duration ?? 0 };
        if (outcome === "failed" || outcome === "flaky") {
          const err = last?.error?.message ?? last?.errors?.map((e) => e.message).join("\n") ?? "";
          row.error = strip(err).slice(0, 2500);
          const ctx = last?.attachments?.find((a) => a.name === "error-context" && a.path);
          if (ctx?.path && fs.existsSync(ctx.path)) {
            const md = fs.readFileSync(ctx.path, "utf8");
            const snap = md.split("```yaml")[1]?.split("```")[0] ?? "";
            row.snapshot = snap.split("\n").filter((l) => l.trim()).slice(0, 70).join("\n");
          }
        }
        if (outcome === "expected-fail") row.note = tst.annotations?.find((a) => a.type === "fail")?.description;
        rows.push(row);
      }
    }
    for (const c of s.suites ?? []) walk(c, t);
  };
  for (const s of json.suites) walk(s, []);
  return rows;
}

function specExcerpt(file: string, line: number, err?: string): string {
  const f = path.join(ROOT, "e2e-deployed", file);
  if (!fs.existsSync(f)) return "";
  const src = fs.readFileSync(f, "utf8").split("\n");
  // Prefer the failing line named in the error's stack, else the test's first line.
  const m = err?.match(new RegExp(`${file.replace(/[.]/g, "\\.")}:(\\d+)`));
  const at = m ? Number(m[1]) : line;
  const from = Math.max(1, Math.min(line, at - 12));
  const to = Math.min(src.length, Math.max(at + 4, line + 6));
  return src.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(4)}${from + i === at ? " >" : "  "} ${l}`).join("\n");
}

function report(o: Opts, checks: Check[], rows: Row[], globalErrors: string[], stamp: string): string {
  const n = (k: Row["outcome"]) => rows.filter((r) => r.outcome === k).length;
  const failed = rows.filter((r) => r.outcome === "failed" || r.outcome === "flaky");
  const L: string[] = [];
  L.push(`# Test run: ${o.url}`, "", `Run ${stamp} · ${new Date().toISOString()} · ${o.chromium ? "Chromium" : "Google Chrome"}${o.headed ? " (headed)" : ""}${o.quick ? " · quick (no scheduler checks)" : ""}${o.grep ? ` · grep "${o.grep}"` : ""}`, "");
  L.push("## Preflight", "", ...checks.map((c) => `- ${c.ok ? "OK  " : c.fatal ? "STOP" : "WARN"} **${c.name}**: ${c.detail}`), "");
  L.push("## Result", "", `| passed | failed | flaky | expected failures (known bugs) | skipped |`, `|---|---|---|---|---|`, `| ${n("passed")} | ${n("failed")} | ${n("flaky")} | ${n("expected-fail")} | ${n("skipped")} |`, "");
  if (globalErrors.length) L.push("## Run errors (setup or teardown)", "", "```", ...globalErrors.map(strip), "```", "");
  const known = rows.filter((r) => r.outcome === "expected-fail");
  if (known.length) L.push("## Known bugs still present", "", ...known.map((r) => `- ${r.title}${r.note ? `: ${r.note}` : ""}`), "");
  if (failed.length) {
    L.push("## Failures", "");
    for (const r of failed) {
      L.push(`### ${r.title}`, "", `\`e2e-deployed/${r.file}:${r.line}\` · ${r.outcome} · ${(r.ms / 1000).toFixed(1)}s`, "", "```", r.error ?? "", "```", "", "Spec:", "```ts", specExcerpt(r.file, r.line, r.error), "```");
      if (r.snapshot) L.push("", "Page at failure (accessibility snapshot, trimmed):", "```yaml", r.snapshot, "```");
      L.push("");
    }
  }
  L.push("## All tests", "", ...rows.map((r) => `- ${{ passed: "✓", failed: "✘", skipped: "-", flaky: "~", "expected-fail": "◌" }[r.outcome]} ${r.title} (${(r.ms / 1000).toFixed(1)}s)`));
  return L.join("\n") + "\n";
}

// ------------------------------------------------------------------ 4. Claude triage
function triage(o: Opts, dir: string, hasFailures: boolean): string | null {
  const which = spawnSync("claude", ["--version"], { encoding: "utf8" });
  if (which.status !== 0) {
    console.log("\nClaude Code CLI not found on PATH: skipping the triage step (report.md has the digest).");
    return null;
  }
  const prompt = `You are triaging a browser test run of the Basil & Brass RSVP agent deployed at ${o.url}.

Read ${path.join(dir, "report.md")} first. Context you can read (read-only):
- TEST_CASES.md: every case, the user flows, and which behaviours only the local suite covers
- e2e-deployed/*.ts: the specs, global setup (mail-safety probe + scheduled events) and helpers
- lib/ and app/: the application code (lib/agent.ts holds the reply, reminder and close logic)
- ${path.join(dir, "artifacts")}: per-test error-context.md files and screenshots

Facts about this suite: the live model (Gemini) reads replies, so wording varies; scheduled tests run on
the real clock (pg_cron ticks every 30 s; 1-minute gap, 2-3 minute windows); every id is stamped and cleaned
up; tests marked test.fail are known bugs and are expected to fail.

${hasFailures ? `For EACH failed or flaky test, decide one of:
  APP BUG      the deployment behaves wrongly against the case rules (cite the rule and the code line)
  TEST BUG     the test asserts something the app never promised, or a wrong selector/count
  FLAKY        timing or model variance; say what made it slow or different
  ENVIRONMENT  the URL, protection, scheduler or data state, not the code
Give: verdict, confidence (high/medium/low), the evidence (quote the error and the exact file:line you read),
and the smallest next step (a fix, a test change, or a repro command). Group failures with one root cause.` : "Everything passed. Say so briefly, then note any slow tests or warnings in the preflight worth watching."}

Finish with "Deployment verdict:" in one line (healthy / degraded / broken) and why.
Write plain markdown, no preamble. Do not edit any file.`;
  console.log("\nAsking Claude Code to reason about the run (read-only)...");
  const args = ["-p", "--output-format", "text", "--allowedTools", "Read", "Grep", "Glob", "--add-dir", dir];
  if (o.model) args.push("--model", o.model);
  const r = spawnSync("claude", args, { cwd: ROOT, input: prompt, encoding: "utf8", timeout: 15 * 60_000, maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout.trim()) {
    console.log(`Claude triage did not complete (exit ${r.status}${r.error ? `: ${r.error.message}` : ""}). ${strip(r.stderr).slice(0, 400)}`);
    return null;
  }
  return r.stdout;
}

// ------------------------------------------------------------------ main
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = path.join(ROOT, "test-runs", stamp);
  fs.mkdirSync(dir, { recursive: true });

  console.log(`Target ${o.url}\n\nPreflight`);
  const checks = await preflight(o.url);
  for (const c of checks) console.log(`  ${c.ok ? "OK  " : c.fatal ? "STOP" : "WARN"} ${c.name}: ${c.detail}`);
  if (checks.some((c) => c.fatal)) {
    fs.writeFileSync(path.join(dir, "report.md"), report(o, checks, [], [], stamp));
    console.log(`\nStopped before running tests. Report: ${path.join(dir, "report.md")}`);
    process.exit(2);
  }

  console.log(`\nRunning the suite in ${o.chromium ? "Chromium" : "Google Chrome"}${o.quick ? " (quick: no scheduler checks)" : " (includes about 4 minutes of real-time scheduler checks)"}...\n`);
  const code = await runSuite(o, dir);

  const jsonPath = path.join(dir, "results.json");
  let rows: Row[] = [];
  let globalErrors: string[] = [];
  if (fs.existsSync(jsonPath)) {
    const json = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    rows = collect(json);
    globalErrors = (json.errors ?? []).map((e: { message?: string }) => e.message ?? String(e));
  } else {
    globalErrors = ["Playwright wrote no results.json; see run.log"];
  }
  fs.writeFileSync(path.join(dir, "report.md"), report(o, checks, rows, globalErrors, stamp));
  const failures = rows.some((r) => r.outcome === "failed" || r.outcome === "flaky") || globalErrors.length > 0;

  if (o.ai && (failures || o.aiAlways)) {
    const t = triage(o, dir, failures);
    if (t) {
      fs.writeFileSync(path.join(dir, "triage.md"), t);
      console.log("\n" + "=".repeat(72) + "\nClaude triage\n" + "=".repeat(72) + "\n" + t);
    }
  }
  const n = (k: Row["outcome"]) => rows.filter((r) => r.outcome === k).length;
  console.log(`\n${n("passed")} passed · ${n("failed")} failed · ${n("flaky")} flaky · ${n("expected-fail")} known bugs · ${n("skipped")} skipped`);
  console.log(`Report:  ${path.join(dir, "report.md")}\nHTML:    npx playwright show-report ${path.join(dir, "html")}`);
  if (fs.existsSync(path.join(dir, "triage.md"))) console.log(`Triage:  ${path.join(dir, "triage.md")}`);
  process.exit(code === 0 && !failures ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
