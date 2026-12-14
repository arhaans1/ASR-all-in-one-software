import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "../tests/helpers";

/**
 * How long a funnel's page takes on the server (its Steps and Settings tabs), with the database behind
 * scripts/perf/latency-proxy.py, as in pages.perf.ts:
 *
 *   python3 scripts/perf/latency-proxy.py 54330 localhost:54329 /tmp/delay &
 *   E2E_APP_DATABASE_URL=postgres://postgres@localhost:54330/asr_e2e PERF_DELAY_FILE=/tmp/delay \
 *     pnpm --filter @asr/e2e exec playwright test --config perf.config.ts perf/funnel.perf.ts
 *
 * Prints the median time until the whole streamed page arrived (the server finished rendering) per one-way database
 * delay (PERF_DELAYS, default "1,5"), over PERF_RUNS runs.
 */
const delays = (process.env.PERF_DELAYS ?? "1,5").split(",").map(Number);
const runs = Number(process.env.PERF_RUNS ?? 9);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

async function setDelay(ms: number) {
  if (!process.env.PERF_DELAY_FILE) throw new Error("Set PERF_DELAY_FILE to the latency proxy's control file.");
  writeFileSync(process.env.PERF_DELAY_FILE, String(ms));
  await new Promise((r) => setTimeout(r, 1200));
}

async function html(page: Page, url: string) {
  await page.goto(url, { waitUntil: "load", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Free guide", level: 1 })).toBeVisible();
  return page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return Math.round(nav.responseEnd - nav.requestStart);
  });
}

test("funnel page on the server", async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await setDelay(0);
  const { subAccountId } = await newWorkspace(page, "Funnelperf");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const url = page.url().split("?")[0]!;

  const rows: string[] = [];
  for (const delay of delays) {
    await setDelay(delay);
    for (const [name, href] of [["Steps tab", url], ["Settings tab", `${url}?tab=settings`]] as const) {
      await html(page, href);
      const got: number[] = [];
      for (let i = 0; i < runs; i++) got.push(await html(page, href));
      rows.push(`| ${delay} ms | ${name} | ${median(got)} |`);
    }
  }
  await setDelay(0);
  console.log(["", "| DB delay (one way) | Funnel page | Full HTML ms (median) |", "|---|---|---|", ...rows, ""].join("\n"));
});
