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
  reporter: [["list"], ["html", { outputFolder: "playwright-report-prod", open: "never" }]],
  globalSetup: "./e2e-deployed/global-setup.ts",
  globalTeardown: "./e2e-deployed/global-teardown.ts",
  use: {
    baseURL: base,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    extraHTTPHeaders: process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
