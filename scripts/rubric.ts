// npm run rubric [-- --min <n>]
// Runs the unit suite and the Playwright suite, then scores the case rubric from their results.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import data from "../rubric/criteria.json";
import { score, format, fromVitest, fromPlaywright, type Criterion, type Suite, type TestResult } from "./rubric-score";

const OUT = path.join(process.cwd(), ".rubric");
const VITEST_JSON = path.join(OUT, "vitest.json");
const PW_JSON = path.join(OUT, "playwright.json");

function run(label: string, cmd: string, args: string[]) {
  console.log(`\n=== ${label}: ${cmd} ${args.join(" ")}\n`);
  // Exit codes are ignored on purpose: failing tests are scored, not fatal.
  spawnSync(cmd, args, { stdio: "inherit", env: { ...process.env, FORCE_COLOR: "1" } });
}

function readJson(file: string): unknown | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function parseMin(argv: string[]): number | null {
  const i = argv.indexOf("--min");
  if (i === -1) return null;
  const n = Number(argv[i + 1]);
  if (!Number.isFinite(n)) {
    console.error("--min needs a number, e.g. --min 90");
    process.exit(2);
  }
  return n;
}

const min = parseMin(process.argv.slice(2));
mkdirSync(OUT, { recursive: true });
rmSync(VITEST_JSON, { force: true });
rmSync(PW_JSON, { force: true });

run("unit suite", "npx", ["vitest", "run", "--reporter=default", "--reporter=json", `--outputFile=${VITEST_JSON}`]);
run("Playwright suite", "npx", ["playwright", "test"]);

const results: TestResult[] = [];
const missing: Suite[] = [];
const v = readJson(VITEST_JSON);
if (v) results.push(...fromVitest(v));
else missing.push("unit");
const p = readJson(PW_JSON);
if (p) results.push(...fromPlaywright(p));
else missing.push("e2e");

const report = score(data.criteria as Criterion[], results, missing);
console.log("\n=== Basil & Brass case rubric\n");
console.log(format(report));

if (min !== null && report.total < min) {
  console.error(`\nScore ${report.total} is below --min ${min}.`);
  process.exit(1);
}
