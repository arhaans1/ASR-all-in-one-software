import { defineConfig, devices } from "@playwright/test";

/**
 * Live smoke test against PRODUCTION (no local servers, no mocks): signs in with a dedicated test account and checks
 * that every "Connect X" button reaches its provider's approval screen and the main pages load. Read-only apart from
 * the test account's own pending connection rows. Run after every deploy:
 *   SMOKE_EMAIL=… SMOKE_PASSWORD=… [SMOKE_SUB_ACCOUNT_ID=…] pnpm --filter @asr/e2e smoke
 * The credentials live only in GitHub Actions secrets (.github/workflows/prod-smoke.yml), never in the repo.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.smoke.ts",
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "smoke-report" }]] : "list",
  use: {
    baseURL: process.env.SMOKE_URL ?? "https://crm.asrmediapro.com",
    trace: "off",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    ...(process.env.PW_CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } } : {}),
  },
});
