import { defineConfig, devices } from "@playwright/test";

// Runs against a deployed app: DEPLOY_URL=https://... npx playwright test -c playwright.deployed.config.ts
// (npm run test:prod runs it against production.) Every event it creates is stamped with SMOKE_STAMP
// and deleted in global teardown; global setup first proves the deployment does not send real email.
const base = process.env.DEPLOY_URL;
if (!base) throw new Error("Set DEPLOY_URL to the deployment to test");
// One id per run, shared by every worker process.
process.env.SMOKE_STAMP ??= Date.now().toString(36).toUpperCase();

export default defineConfig({
  testDir: "e2e-deployed",
  // One worker, files in name order: zz-scheduled.spec.ts runs last, by when its real-time events
  // (created in global setup) have mostly run their course.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  // scripts/test-url.ts adds a JSON report (PW_JSON_OUT) for the Claude triage step.
  reporter: [
    ["list"],
    ["html", { outputFolder: process.env.PW_HTML_OUT ?? "playwright-report-prod", open: "never" }],
    ...(process.env.PW_JSON_OUT ? [["json", { outputFile: process.env.PW_JSON_OUT }] as ["json", { outputFile: string }]] : []),
  ],
  outputDir: process.env.PW_OUTPUT_DIR ?? "test-results",
  // SKIP_SCHEDULED=1 leaves out the real-time scheduler checks (about 4 minutes of waiting).
  testIgnore: process.env.SKIP_SCHEDULED === "1" ? ["**/zz-scheduled.spec.ts"] : [],
  globalSetup: "./e2e-deployed/global-setup.ts",
  globalTeardown: "./e2e-deployed/global-teardown.ts",
  use: {
    baseURL: base,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    extraHTTPHeaders: process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS } : {},
  },
  // PW_CHANNEL=chrome drives the installed Google Chrome instead of bundled Chromium; PW_HEADED=1 shows it.
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.PW_CHANNEL || undefined, headless: process.env.PW_HEADED !== "1" } }],
});
