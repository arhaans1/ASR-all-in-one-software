import { defineConfig, devices } from "@playwright/test";
import { APP_URL } from "./servers/env";

/**
 * End-to-end tests of the money flows against a production build of the web app, with a fresh local
 * database, a fake Supabase Auth and mocks for every paid outside service (see servers/). Build first:
 * `pnpm --filter @asr/e2e e2e:build`, then `pnpm --filter @asr/e2e e2e` (see README.md).
 */
export default defineConfig({
  testDir: "./tests",
  // The flows share one database and server, but each signs up its own agency, so two run side by side
  // (about 40% faster). E2E_WORKERS=1 runs them one at a time.
  workers: Number(process.env.E2E_WORKERS ?? 2),
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: APP_URL,
    // Traces only for a retried test (CI), to see why it failed without recording every run.
    trace: process.env.CI ? "on-first-retry" : "off",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    launchOptions: {
      // The gateways' own scripts never load in tests: a checkout without a stand-in window (tests/gateway-windows.ts)
      // goes to the payment page, which is the automatic fallback for real buyers too.
      args: [`--host-resolver-rules=${["checkout.razorpay.com", "js.stripe.com", "sdk.cashfree.com", "*.payu.in", "js.instamojo.com", "www.paypal.com"].map((h) => `MAP ${h} ~NOTFOUND`).join(",")}`],
      ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
    },
  },
  webServer: {
    command: "pnpm exec tsx servers/start.ts",
    url: `${APP_URL}/api/health`,
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    stdout: "pipe",
    stderr: "pipe",
  },
});
