import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "../tests/helpers";

/**
 * How long the main screens take to show after a click in the sidebar (soft navigation), in a production build:
 * Library, Contacts, Conversations, Funnels, Websites, Calendars and Settings. Run like pages.perf.ts (no latency proxy
 * needed: the database delay is whatever the server has). PERF_RTT adds a browser↔server round trip (default 60 ms,
 * about India to Singapore) with Chrome's network emulation.
 *
 * For each screen it measures a click after the pointer rested on the link (the intent prefetch has time to run) and a
 * click straight away, the time until the new screen is the current page and nothing is loading, and the bytes of the
 * page data (RSC) the browser fetched for it.
 */
const runs = Number(process.env.PERF_RUNS ?? 5);
const rtt = Number(process.env.PERF_RTT ?? 60);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

async function shown(page: Page, href: string): Promise<number> {
  const handle = await page.waitForFunction(
    (h: string) => {
      if (location.pathname !== h) return false;
      if (document.querySelector('main[aria-busy="true"], [data-testid="route-loading"], [data-testid="library-loading"]')) return false;
      if (!document.querySelector(`a[data-nav-item][aria-current="page"][href="${h}"]`)) return false;
      return performance.now();
    },
    href,
    { polling: "raf", timeout: 60_000 },
  );
  return (await handle.jsonValue()) as number;
}

test("sidebar navigation between the main screens", async ({ page }) => {
  test.setTimeout(15 * 60_000);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Menuperf");
  const [owner] = await db<{ id: string }[]>`select user_id as id from agency_members where agency_id = ${agencyId} limit 1`;
  await db`insert into contacts (agency_id, sub_account_id, first_name, email) select ${agencyId}, ${sub}, 'Lead ' || g, 'lead' || g || '@perf.test' from generate_series(1, 60) g`;
  await db`insert into media_assets (agency_id, sub_account_id, folder, bucket, name, path, mime, size_bytes, created_by)
    select ${agencyId}, ${sub}, 'other', 'library', 'Brief ' || g || '.pdf', ${sub} || '/docs/' || gen_random_uuid() || '.pdf', 'application/pdf', 120000, ${owner!.id}
    from generate_series(1, 40) g`;

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: rtt, downloadThroughput: -1, uploadThroughput: -1 });

  // RSC bytes per navigation: the page data fetched with the RSC header (prefetches included).
  let rscBytes = 0;
  page.on("requestfinished", async (req) => {
    if (!(await req.allHeaders())["rsc"]) return;
    const s = await req.sizes().catch(() => null);
    if (s) rscBytes += s.responseBodySize + s.responseHeadersSize;
  });

  const screens: [string, string][] = [
    ["Library", `/s/${sub}/media`],
    ["Contacts", `/s/${sub}/contacts`],
    ["Conversations", `/s/${sub}/conversations`],
    ["Funnels", `/s/${sub}/funnels`],
    ["Websites", `/s/${sub}/websites`],
    ["Calendars", `/s/${sub}/calendars`],
    ["Settings", `/s/${sub}/profile`],
  ];
  await page.goto(`/s/${sub}/dashboard`);
  for (const [, href] of screens) await expect(page.locator(`a[data-nav-item][href="${href}"]`).first()).toBeAttached();

  const go = async (href: string, rest: number) => {
    const link = page.locator(`a[data-nav-item][href="${href}"]`).first();
    await link.scrollIntoViewIfNeeded();
    await link.hover();
    if (rest) await page.waitForTimeout(rest);
    rscBytes = 0;
    const t0 = await page.evaluate(() => performance.now());
    await link.click();
    const ms = Math.round((await shown(page, href)) - t0);
    await page.waitForTimeout(300);
    return { ms, kb: Math.round(rscBytes / 1024) };
  };

  const rows: string[] = [];
  const results: Record<string, { rested: number[]; direct: number[]; kb: number[] }> = {};
  for (let i = 0; i < runs + 1; i++) {
    for (const [name, href] of screens) {
      // Leave the page first so each click is a real move (from the dashboard, never from the same screen).
      await page.goto(`/s/${sub}/dashboard`);
      await page.waitForTimeout(800);
      const rested = await go(href, 350);
      await page.goto(`/s/${sub}/dashboard`);
      await page.waitForTimeout(800);
      const direct = await go(href, 0);
      if (i === 0) continue; // warm-up round
      const r = (results[name] ??= { rested: [], direct: [], kb: [] });
      r.rested.push(rested.ms);
      r.direct.push(direct.ms);
      r.kb.push(direct.kb);
    }
  }
  for (const [name] of screens) {
    const r = results[name]!;
    rows.push(`| ${name} | ${median(r.rested)} | ${median(r.direct)} | ${median(r.kb)} |`);
  }
  console.log(
    [
      "",
      `RTT ${rtt} ms, ${runs} runs (median)`,
      "| Screen | Click after a 350 ms rest, ms | Click straight away, ms | Page data, KB |",
      "|---|---|---|---|",
      ...rows,
      "",
    ].join("\n"),
  );
});
