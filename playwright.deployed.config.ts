import { defineConfig, devices } from "@playwright/test";

// Runs against a deployed app: DEPLOY_URL=https://... npx playwright test -c playwright.deployed.config.ts
const base = process.env.DEPLOY_URL;
if (!base) throw new Error("Set DEPLOY_URL to the deployment to test");
// One id per run, shared by every worker process.
process.env.SMOKE_STAMP ??= Date.now().toString(36).toUpperCase();

export default defineConfig({
  testDir: "e2e-deployed",
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: {
    baseURL: base,
    trace: "retain-on-failure",
    extraHTTPHeaders: process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
