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

/** What "content shown" means on a page, checked in the page every animation frame (no polling gaps). */
type Ready = { kind: "library" } | { kind: "heading"; re: string } | { kind: "tab"; name: string };

/** Waits (in the page, every frame) until `ready` holds; returns the page's clock (ms since its navigation began). */
async function shownAt(page: Page, ready: Ready): Promise<number> {
  const handle = await page.waitForFunction(
    (r: Ready) => {
      if (document.querySelector('[data-testid="route-loading"], [data-testid="library-loading"]')) return false;
      let ok = false;
      if (r.kind === "library") ok = !!document.querySelector('nav[aria-label="Library folders"]');
      else if (r.kind === "heading") ok = [...document.querySelectorAll("h1")].some((h) => new RegExp(r.re).test(h.textContent ?? ""));
      else {
        const link = [...document.querySelectorAll('nav[aria-label="Library folders"] a[aria-current="page"]')].some((a) => a.textContent?.trim() === r.name);
        ok = link && !!document.querySelector(`section[aria-label="${CSS.escape(r.name)}"]`);
      }
      return ok ? performance.now() : false;
    },
    ready,
    { polling: "raf", timeout: 60_000 },
  );
  return Math.round((await handle.jsonValue()) as number);
}

async function load(page: Page, url: string, ready: Ready) {
  await page.goto(url, { waitUntil: "commit", timeout: 60_000 });
  const content = await shownAt(page, ready);
  // TTFB: the server's first byte (pages stream a loading shell first). html: the whole streamed page received, i.e.
  // when the server finished rendering. content: the page's own clock when its content showed.
  const { ttfb, html } = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav ? { ttfb: Math.round(nav.responseStart - nav.requestStart), html: Math.round(nav.responseEnd - nav.requestStart) } : { ttfb: -1, html: -1 };
  });
  return { ttfb, html, content };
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

  const library: Ready = { kind: "library" };
  const pages: [string, string, Ready][] = [
    ["Library", `/s/${sub}/media`, library],
    ["Dashboard › Library", `/s/${sub}/dashboard/library`, library],
    ["Contacts", `/s/${sub}/contacts`, { kind: "heading", re: "Contacts" }],
    ["Conversations", `/s/${sub}/conversations`, { kind: "heading", re: "Conversations|Inbox" }],
  ];

  const rows: string[] = [];
  for (const delay of delays) {
    await setDelay(delay);
    for (const [name, url, ready] of pages) {
      await load(page, url, ready); // warm up (compiled routes, connections)
      const got = [];
      for (let i = 0; i < runs; i++) got.push(await load(page, url, ready));
      rows.push(`| ${delay} ms | ${name} | ${median(got.map((g) => g.ttfb))} | ${median(got.map((g) => g.html))} | ${median(got.map((g) => g.content))} |`);
    }
    // Switching the Library's tabs (soft navigation): click a tab until its folder shows. First visits (nothing loaded
    // yet: a fresh page each run), then revisits of tabs already seen.
    const nav = page.getByRole("navigation", { name: "Library folders" });
    const open = async (f: { name: string }) => {
      const link = nav.getByRole("link", { name: f.name, exact: true });
      await link.hover(); // a person's pointer reaches the tab before the click
      const t0 = await page.evaluate(() => performance.now());
      await link.click();
      return (await shownAt(page, { kind: "tab", name: f.name })) - Math.round(t0);
    };
    const first: number[] = [];
    const again: number[] = [];
    for (let i = 0; i < runs; i++) {
      await load(page, `/s/${sub}/media`, library);
      await page.waitForTimeout(1500); // what a person does in the first moment: look at the page
      for (const f of folders.slice(1, 4)) first.push(await open(f));
      for (const f of folders.slice(0, 4)) again.push(await open(f));
    }
    // In-app navigation from the menu (what people do most): Library → Contacts → Conversations → Library.
    const menu: [string, Ready][] = [
      ["Contacts", { kind: "heading", re: "Contacts" }],
      ["Conversations", { kind: "heading", re: "Conversations|Inbox" }],
      ["Library", library],
    ];
    const soft: Record<string, number[]> = {};
    for (let i = 0; i < runs; i++) {
      await load(page, `/s/${sub}/media`, library);
      await page.waitForTimeout(1500);
      for (const [name, ready] of menu) {
        const link = page.getByRole("navigation").first().getByRole("link", { name, exact: true }).first();
        await link.hover();
        const t0 = await page.evaluate(() => performance.now());
        await link.click();
        (soft[name] ??= []).push((await shownAt(page, ready)) - Math.round(t0));
        await page.waitForTimeout(500);
      }
    }
    for (const [name] of menu) rows.push(`| ${delay} ms | Menu → ${name} | n/a | n/a | ${median(soft[name]!)} |`);
    rows.push(`| ${delay} ms | Library tab switch, first visit | n/a | n/a | ${median(first)} |`);
    rows.push(`| ${delay} ms | Library tab switch, revisit | n/a | n/a | ${median(again)} |`);
  }
  await setDelay(0);
  console.log(["", "| DB delay (one way) | Page | TTFB ms | Full HTML ms | Time to content ms |", "|---|---|---|---|---|", ...rows, ""].join("\n"));
});
