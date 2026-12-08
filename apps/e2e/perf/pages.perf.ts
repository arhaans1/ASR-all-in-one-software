import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "../tests/helpers";

/**
 * How long pages take when the database is far away (docs/ARCHITECTURE.md "Region"). Run the app with its database
 * behind scripts/perf/latency-proxy.py and point PERF_DELAY_FILE at the proxy's control file:
 *
 *   python3 scripts/perf/latency-proxy.py 54330 localhost:54329 /tmp/delay &
 *   E2E_APP_DATABASE_URL=postgres://postgres@localhost:54330/asr_e2e PERF_DELAY_FILE=/tmp/delay \
 *     pnpm --filter @asr/e2e exec playwright test --config perf.config.ts
 *
 * For each one-way delay (PERF_DELAYS, default "105,1": US East to Singapore, then the same region) it loads the
 * Library, the Dashboard's Library tab, Contacts and Conversations, and switches between the Library's tabs, and
 * prints the median TTFB (server time to the first byte) and time to content (the page's heading shown, no loading
 * state left) over PERF_RUNS runs.
 */
const delays = (process.env.PERF_DELAYS ?? "105,1").split(",").map(Number);
const runs = Number(process.env.PERF_RUNS ?? 3);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

async function setDelay(ms: number) {
  if (!process.env.PERF_DELAY_FILE) throw new Error("Set PERF_DELAY_FILE to the latency proxy's control file.");
  writeFileSync(process.env.PERF_DELAY_FILE, String(ms));
  await new Promise((r) => setTimeout(r, 1200)); // the proxy re-reads it every 0.5 s
}

async function contentShown(page: Page, ready: () => Promise<void>) {
  await ready();
  await expect(page.getByTestId("route-loading")).toHaveCount(0, { timeout: 60_000 });
}

async function load(page: Page, url: string, ready: () => Promise<void>) {
  const t0 = Date.now();
  await page.goto(url, { waitUntil: "commit", timeout: 60_000 });
  await contentShown(page, ready);
  const content = Date.now() - t0;
  const ttfb = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav ? Math.round(nav.responseStart - nav.requestStart) : -1;
  });
  return { ttfb, content };
}

test("page speed with a far and a near database", async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await setDelay(0);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Perf");
  // The agency's starter Library folders, applied to the account.
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByTestId("template-tab-ads")).toBeVisible();
  await page.getByRole("button", { name: "Apply to existing accounts" }).click();
  await expect(page.getByText(/Missing folders added to 1 client account/)).toBeVisible();
  // Library folders from the starter, and 40 files in the first tab (a realistic folder).
  const folders = await db<{ id: string; name: string }[]>`select id, name from media_folders where sub_account_id = ${sub} and parent_id is null order by position`;
  expect(folders.length, "the managed account has the starter's Library tabs").toBeGreaterThan(2);
  const [owner] = await db<{ id: string }[]>`select user_id as id from agency_members where agency_id = ${agencyId} limit 1`;
  await db`insert into media_assets (agency_id, sub_account_id, folder, folder_id, bucket, name, path, mime, size_bytes, created_by)
    select ${agencyId}, ${sub}, 'other', ${folders[0]!.id}, 'library', 'Brief ' || g || '.pdf', ${sub} || '/docs/' || gen_random_uuid() || '.pdf', 'application/pdf', 120000, ${owner!.id}
    from generate_series(1, 40) g`;
  await db`insert into contacts (agency_id, sub_account_id, first_name, email) select ${agencyId}, ${sub}, 'Lead ' || g, 'lead' || g || '@perf.test' from generate_series(1, 60) g`;

  const heading = (name: RegExp) => () => expect(page.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: 60_000 });
  const libraryTabs = () => expect(page.getByRole("navigation", { name: "Library folders" })).toBeVisible({ timeout: 60_000 });
  const pages: [string, string, () => Promise<void>][] = [
    ["Library", `/s/${sub}/media`, libraryTabs],
    ["Dashboard › Library", `/s/${sub}/dashboard/library`, libraryTabs],
    ["Contacts", `/s/${sub}/contacts`, heading(/Contacts/)],
    ["Conversations", `/s/${sub}/conversations`, heading(/Conversations|Inbox/)],
  ];

  const rows: string[] = [];
  for (const delay of delays) {
    await setDelay(delay);
    for (const [name, url, ready] of pages) {
      await load(page, url, ready); // warm up (compiled routes, connections)
      const got = [];
      for (let i = 0; i < runs; i++) got.push(await load(page, url, ready));
      rows.push(`| ${delay} ms | ${name} | ${median(got.map((g) => g.ttfb))} | ${median(got.map((g) => g.content))} |`);
    }
    // Switching the Library's tabs (soft navigation): click a tab until its folder shows. First visits (nothing loaded
    // yet: a fresh page each run), then revisits of tabs already seen.
    const nav = page.getByRole("navigation", { name: "Library folders" });
    const open = async (f: { name: string }) => {
      const t0 = Date.now();
      await nav.getByRole("link", { name: f.name, exact: true }).click();
      await expect(nav.getByRole("link", { name: f.name, exact: true })).toHaveAttribute("aria-current", "page", { timeout: 60_000 });
      await expect(page.getByRole("region", { name: f.name, exact: true })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("library-loading")).toHaveCount(0, { timeout: 60_000 });
      return Date.now() - t0;
    };
    const first: number[] = [];
    const again: number[] = [];
    for (let i = 0; i < runs; i++) {
      await load(page, `/s/${sub}/media`, libraryTabs);
      await page.waitForTimeout(1500); // what a person does in the first moment: look at the page
      for (const f of folders.slice(1, 4)) first.push(await open(f));
      for (const f of folders.slice(0, 4)) again.push(await open(f));
    }
    rows.push(`| ${delay} ms | Library tab switch, first visit | n/a | ${median(first)} |`);
    rows.push(`| ${delay} ms | Library tab switch, revisit | n/a | ${median(again)} |`);
  }
  await setDelay(0);
  console.log(["", "| DB delay (one way) | Page | TTFB ms | Time to content ms |", "|---|---|---|---|", ...rows, ""].join("\n"));
});
