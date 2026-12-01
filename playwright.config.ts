import { defineConfig, devices } from "@playwright/test";

const APP_PORT = 3310;
const GEMINI_PORT = 3319;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["json", { outputFile: ".rubric/playwright.json" }]],
  use: { baseURL: `http://127.0.0.1:${APP_PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "npx tsx e2e/fake-gemini.ts",
      url: `http://127.0.0.1:${GEMINI_PORT}/health`,
      env: { FAKE_GEMINI_PORT: String(GEMINI_PORT) },
      reuseExistingServer: false,
    },
    {
      command: `npx next dev -p ${APP_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${APP_PORT}/api/state`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        DB_DRIVER: "pglite",
        NEXT_DIST_DIR: ".next-e2e",
        ENABLE_TEST_ROUTES: "1",
        GEMINI_API_KEY: "test-key",
        GEMINI_BASE_URL: `http://127.0.0.1:${GEMINI_PORT}`,
        RESEND_API_KEY: "",
        MOCK_RECIPIENT: "",
        MAIL_DRIVER: "",
        MAIL_LIVE: "",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
        GMAIL_REFRESH_TOKEN: "",
        DATABASE_URL: "",
      },
    },
  ],
});
