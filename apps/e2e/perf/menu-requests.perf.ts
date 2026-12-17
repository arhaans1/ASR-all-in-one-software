import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "../tests/helpers";

/**
 * Menu clicks: one request (docs/ARCHITECTURE.md). Which page-data (RSC) requests one click in the sidebar makes, in
 * order, with their timing, after the pointer rested on the item for each of PROBE_RESTS ms (default 0, 150, 400).
 * A click should be one request; the route-tree warm-up runs before it, after landing. Prints a line per request
 * (start and end relative to the click, kind, segment) and a summary per rest: the time from the click until the page
 * shows, and the requests for the clicked page that started between the pointer reaching the link and the page
 * showing (other links' warm-up is counted apart). Never fails on timing.
 *
 *   cd apps/e2e && PERF_RTT=400 pnpm exec playwright test --config perf.config.ts perf/menu-requests.perf.ts --trace off
 *
 * PERF_RTT adds browser↔server latency (Chrome's network emulation; 400 ms makes request chains easy to see).
 * PROBE_LAND is how long after landing the click comes (default 3000 ms); PROBE_SCREENS picks the menu items.
 */
test("RSC requests per sidebar click", async ({ page }) => {
  test.setTimeout(15 * 60_000);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Rscprobe");
  await db`insert into contacts (agency_id, sub_account_id, first_name, email) select ${agencyId}, ${sub}, 'Lead ' || g, 'lead' || g || '@perf.test' from generate_series(1, 30) g`;
  const screens = (process.env.PROBE_SCREENS ?? "contacts,calendars,payments,automations,funnels,conversations").split(",").map((s) => `/s/${sub}/${s}`);
  const rtt = Number(process.env.PERF_RTT ?? 0);
  const land = Number(process.env.PROBE_LAND ?? 3000);
  if (rtt) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: rtt, downloadThroughput: -1, uploadThroughput: -1 });
  }
  await page.goto(`/s/${sub}/dashboard`);
  let t0 = 0;
  let clicking = false;
  const log: string[] = [];
  let starts: { start: number; path: string }[] = [];
  page.on("request", (req) => {
    const h = req.headers();
    if (!h["rsc"] && !req.url().includes("_rsc=")) return;
    const kind = h["next-router-prefetch"] ? `pf:${h["next-router-prefetch"]}` : h["next-action"] ? "action" : "nav";
    const start = Math.round(performance.now() - t0);
    if (clicking) starts.push({ start, path: new URL(req.url()).pathname });
    req
      .response()
      .then(async (res) => {
        await res?.finished();
        if (!clicking) return;
        log.push(`  ${kind.padEnd(8)} ${String(start).padStart(5)} → ${String(Math.round(performance.now() - t0)).padStart(5)} ms  ${res?.status()} ${new URL(req.url()).pathname} seg=${h["next-router-segment-prefetch"] ?? ""}`);
      })
      .catch(() => {});
  });
  const rests = (process.env.PROBE_RESTS ?? "0,150,400").split(",").map(Number);
  const summary: string[] = [];
  for (const rest of rests) {
    const times: number[] = [];
    const counts: number[] = [];
    for (const href of screens) {
      await page.goto(`/s/${sub}/dashboard`);
      await page.waitForTimeout(land);
      const link = page.locator(`a[data-nav-item][href="${href}"]`).first();
      await link.scrollIntoViewIfNeeded();
      log.length = 0;
      starts = [];
      clicking = true;
      t0 = performance.now();
      if (rest) {
        await link.hover();
        await page.waitForTimeout(rest);
      }
      await link.click({ delay: 0 });
      await page.waitForURL((u) => u.pathname === href);
      await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
      const shownAt = Math.round(performance.now() - t0);
      const shown = shownAt - rest;
      await page.waitForTimeout(1500 + 3 * rtt);
      clicking = false;
      const window = starts.filter((s) => s.start >= 0 && s.start <= shownAt);
      const own = window.filter((s) => s.path === href).length;
      times.push(shown);
      counts.push(own);
      console.log(`rest ${rest} ms ${href.split("/").pop()}: shown ${shown} ms after the click, ${own} request(s) for the page (+${window.length - own} warming other links)\n${log.join("\n")}`);
    }
    const sorted = [...times].sort((a, b) => a - b);
    summary.push(`rest ${String(rest).padStart(3)} ms: median shown ${sorted[Math.floor(sorted.length / 2)]} ms after the click (min ${sorted[0]}, max ${sorted.at(-1)}); requests for the page per click ${counts.join(",")}`);
  }
  console.log(`\nRTT ${rtt} ms, click ${land} ms after landing\n${summary.join("\n")}`);
});
