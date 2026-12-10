import { defineConfig, devices } from "@playwright/test";
import config from "./playwright.config";

/**
 * Speed measurements (not tests): `pnpm --filter @asr/e2e exec playwright test --config perf.config.ts`, with the app's
 * database behind scripts/perf/latency-proxy.py (see apps/e2e/perf/pages.perf.ts). Prints a table; never fails CI.
 */
export default defineConfig({
  ...config,
  testDir: "./perf",
  testMatch: /\.perf\.ts$/,
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  use: { ...config.use, ...devices["Desktop Chrome"], actionTimeout: 60_000, navigationTimeout: 90_000 },
});
