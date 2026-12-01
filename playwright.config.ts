import { defineConfig, devices } from "@playwright/test";

const APP_PORT = 3310;
const GMAIL_APP_PORT = 3311;
const GEMINI_PORT = 3319;
const GMAIL_PORT = 3318;

// .env.local may hold real Google credentials; every server here overrides all of them.
const offline = {
  DB_DRIVER: "pglite",
  DATABASE_URL: "",
  ENABLE_TEST_ROUTES: "1",
  GEMINI_API_KEY: "test-key",
  GEMINI_BASE_URL: `http://127.0.0.1:${GEMINI_PORT}`,
  RESEND_API_KEY: "",
  MOCK_RECIPIENT: "",
  MAIL_LIVE: "",
  TICK_INTERVAL_SECONDS: "0", // no local scheduler: the tests move time themselves
  CRON_SECRET: "", // /api/tick open to the test runner
};

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["json", { outputFile: ".rubric/playwright.json" }]],
  use: { trace: "retain-on-failure" },
  projects: [
    // The dashboard with mail stored only.
    { name: "chromium", testIgnore: /gmail\//, use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${APP_PORT}` } },
    // The same app sending and reading mail through a fake Gmail (never the real one).
    { name: "gmail", testMatch: /gmail\/.*\.spec\.ts/, use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${GMAIL_APP_PORT}` } },
  ],
  webServer: [
    {
      command: "npx tsx e2e/fake-gemini.ts",
      url: `http://127.0.0.1:${GEMINI_PORT}/health`,
      env: { FAKE_GEMINI_PORT: String(GEMINI_PORT) },
      reuseExistingServer: false,
    },
    {
      command: "npx tsx e2e/fake-gmail.ts",
      url: `http://127.0.0.1:${GMAIL_PORT}/health`,
      env: { FAKE_GMAIL_PORT: String(GMAIL_PORT) },
      reuseExistingServer: false,
    },
    {
      command: `npx next dev -p ${APP_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${APP_PORT}/api/state`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: { ...offline, NEXT_DIST_DIR: ".next-e2e", MAIL_DRIVER: "", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", GMAIL_REFRESH_TOKEN: "" },
    },
    {
      command: `npx next dev -p ${GMAIL_APP_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${GMAIL_APP_PORT}/api/state`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        ...offline,
        NEXT_DIST_DIR: ".next-e2e-gmail",
        MAIL_DRIVER: "gmail",
        GOOGLE_CLIENT_ID: "cid",
        GOOGLE_CLIENT_SECRET: "secret",
        GMAIL_REFRESH_TOKEN: "test-refresh",
        GMAIL_API_BASE: `http://127.0.0.1:${GMAIL_PORT}`,
        GOOGLE_TOKEN_URL: `http://127.0.0.1:${GMAIL_PORT}/token`,
        GMAIL_POLL_SECONDS: "0",
      },
    },
  ],
});
