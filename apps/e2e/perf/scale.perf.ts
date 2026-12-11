import { request as httpRequest } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, newWorkspace, tick, unique } from "../tests/helpers";
import { APP_PORT } from "../servers/env";

/**
 * Does the app stay as fast as an agency grows? Synthetic load-test data only, on the local production build:
 *
 *   pnpm --filter @asr/e2e exec playwright test --config perf.config.ts scale
 *
 * One agency signs up through the app and builds a real paid VSL funnel (MCP) on its own domain. Then the agency is
 * grown, in steps (SCALE_STAGES, default "1,100" client accounts), to N client accounts that each have SCALE_FUNNELS
 * (20) copies of that funnel with all its pages and a domain, SCALE_CONTACTS (1000) contacts, 200 conversations of 5
 * messages and 200 deals. Every account, the measured one included, gets the same amount. At each step it prints:
 *
 * - public pages on many domains (the server's render, which is what a visitor waits for when the edge cache doesn't
 *   have the page yet; a repeat visit in production comes from the edge cache and never reaches the server): first and
 *   repeat request, p50 / p95 TTFB over random pages of random accounts;
 * - the public lookups in the database (per call);
 * - the app's pages (TTFB, full HTML, time to content; median of PERF_RUNS) and switching tabs from the menu;
 * - one run of the background jobs tick.
 *
 * Nothing is sent anywhere: the e2e servers refuse outside hosts, emails end at .scale.test and contacts have no phone.
 */
const stages = (process.env.SCALE_STAGES ?? "1,100").split(",").map(Number);
const FUNNELS = Number(process.env.SCALE_FUNNELS ?? 20);
const CONTACTS = Number(process.env.SCALE_CONTACTS ?? 1000);
const CONVERSATIONS = Math.min(200, CONTACTS);
const DEALS = Math.min(200, CONTACTS);
const runs = Number(process.env.PERF_RUNS ?? 5);
const PUBLIC_SAMPLE = Number(process.env.SCALE_PUBLIC_SAMPLE ?? 60);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : -1);
const p95 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))]! : -1);

async function connect(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const res = await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } });
  const { access_token } = await res.json();
  let id = 0;
  return async <T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const result = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)).result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

/** A visitor's request for a client domain's page, as the edge would send it to the app: TTFB and whole response. */
function visit(host: string, path: string): Promise<{ status: number; ttfb: number; total: number; bytes: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = httpRequest({ host: "127.0.0.1", port: APP_PORT, path, headers: { host: `${host}:${APP_PORT}`, "user-agent": "Mozilla/5.0 (load test)", accept: "text/html" } }, (res) => {
      const ttfb = performance.now() - t0;
      let bytes = 0;
      res.on("data", (c: Buffer) => (bytes += c.length));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, ttfb: Math.round(ttfb), total: Math.round(performance.now() - t0), bytes }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** Grows the agency to `total` client accounts, each with the same synthetic funnels, pages, domain, contacts and deals. */
async function grow(agencyId: string, measured: string, templateFunnel: string, total: number) {
  const t0 = performance.now();
  const [{ n: have }] = await db<{ n: number }[]>`select count(*)::int as n from sub_accounts where agency_id = ${agencyId}`;
  if (total > have) {
    await db`insert into sub_accounts (agency_id, name) select ${agencyId}, 'Load test client ' || g from generate_series(${have + 1}::int, ${total}::int) g`;
  }
  // Accounts (the measured one included) that don't have their synthetic data yet.
  const fresh = (await db<{ id: string }[]>`
    select s.id from sub_accounts s where s.agency_id = ${agencyId}
      and not exists (select 1 from funnels f where f.sub_account_id = s.id and f.name like 'Load test funnel %')`).map((r) => r.id);
  if (!fresh.length) return 0;
  const copies = (sub: string) => (sub === measured ? FUNNELS - 1 : FUNNELS);
  for (const batch of chunks(fresh, 25)) {
    await db.begin(async (tx) => {
      for (const sub of batch) {
        await tx`
          insert into funnels (agency_id, sub_account_id, name, type, status, settings, assets, checklist, published_at)
          select ${agencyId}, ${sub}, 'Load test funnel ' || g, tf.type, tf.status, tf.settings, tf.assets, tf.checklist, now()
          from funnels tf cross join generate_series(1, ${copies(sub)}::int) g where tf.id = ${templateFunnel}`;
      }
      await tx`
        insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
        select f.agency_id, f.sub_account_id, tp.title, tp.slug || '-f' || substring(f.name from '[0-9]+$'), tp.content, tp.published_content, now()
        from funnels f
        cross join (select p.* from funnel_steps st join pages p on p.id = st.page_id where st.funnel_id = ${templateFunnel}) tp
        where f.sub_account_id = any(${batch}::uuid[]) and f.name like 'Load test funnel %'`;
      await tx`
        insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, page_id, ref_id, url)
        select f.agency_id, f.sub_account_id, f.id, st.position, st.key, st.name, st.kind, p.id, st.ref_id, st.url
        from funnels f
        cross join funnel_steps st
        left join pages tp on tp.id = st.page_id
        left join pages p on p.sub_account_id = f.sub_account_id and p.slug = tp.slug || '-f' || substring(f.name from '[0-9]+$')
        where st.funnel_id = ${templateFunnel} and f.sub_account_id = any(${batch}::uuid[]) and f.name like 'Load test funnel %'`;
      await tx`
        insert into domains (agency_id, sub_account_id, hostname, status, home_page_id)
        select s.agency_id, s.id, 'lt-' || left(s.id::text, 8) || '.scale.test', 'active',
          (select p.id from pages p where p.sub_account_id = s.id and p.slug like '%-f1' order by p.created_at limit 1)
        from sub_accounts s where s.id = any(${batch}::uuid[]) and s.id <> ${measured}`;
      await tx`
        insert into contacts (agency_id, sub_account_id, first_name, last_name, email, tags, source)
        select ${agencyId}, s, 'Lead', 'Number ' || g, 'lead' || g || '@' || left(s::text, 8) || '.scale.test', array['load-test'], 'Load test'
        from unnest(${batch}::uuid[]) s cross join generate_series(1, ${CONTACTS}::int) g`;
      await tx`
        insert into conversations (agency_id, sub_account_id, contact_id, status, last_message_at, last_message_preview, unread_count)
        select c.agency_id, c.sub_account_id, c.id, 'open', now() - random() * interval '30 days', 'Load test message', 0
        from (select c.*, row_number() over (partition by c.sub_account_id order by c.id) rn from contacts c
              where c.sub_account_id = any(${batch}::uuid[]) and c.source = 'Load test') c
        where c.rn <= ${CONVERSATIONS}`;
      await tx`
        insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, created_at)
        select v.agency_id, v.sub_account_id, v.id, case when g % 2 = 1 then 'inbound' else 'outbound' end, 'email', 'Load test',
          'Load test message ' || g, 'delivered', v.last_message_at - (5 - g) * interval '1 hour'
        from conversations v cross join generate_series(1, 5) g
        where v.sub_account_id = any(${batch}::uuid[]) and v.last_message_preview = 'Load test message'`;
      for (const sub of batch) {
        const [pl] = await tx<{ id: string }[]>`insert into pipelines (agency_id, sub_account_id, name) values (${agencyId}, ${sub}, 'Load test pipeline') returning id`;
        await tx`insert into pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position)
          select ${agencyId}, ${sub}, ${pl!.id}, s, i from unnest(array['New', 'Contacted', 'Proposal', 'Won']) with ordinality as t(s, i)`;
        await tx`
          insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency)
          select ${agencyId}, ${sub}, ${pl!.id}, (select id from pipeline_stages where pipeline_id = ${pl!.id} order by position offset (c.rn % 4) limit 1),
            c.id, 'Load test deal ' || c.rn, 1000 + c.rn, 'INR'
          from (select id, row_number() over (order by id) rn from contacts where sub_account_id = ${sub} and source = 'Load test' limit ${DEALS}) c`;
      }
    });
  }
  await db`analyze`;
  return Math.round(performance.now() - t0);
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Waits (in the page, every frame) until the page shows its heading and no loading state; returns the page's clock. */
async function shownAt(page: Page): Promise<number> {
  const handle = await page.waitForFunction(
    () => {
      if (document.querySelector('[data-testid="route-loading"], [data-testid="library-loading"]')) return false;
      // The page's heading, or (a page without one) the whole streamed page in.
      return document.querySelector("main h1, h1") || document.readyState === "complete" ? performance.now() : false;
    },
    undefined,
    { polling: "raf", timeout: 60_000 },
  );
  return Math.round((await handle.jsonValue()) as number);
}

async function load(page: Page, url: string) {
  await page.goto(url, { waitUntil: "commit", timeout: 60_000 });
  const content = await shownAt(page);
  const { ttfb, html } = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav ? { ttfb: Math.round(nav.responseStart - nav.requestStart), html: Math.round(nav.responseEnd - nav.requestStart) } : { ttfb: -1, html: -1 };
  });
  return { ttfb, html, content };
}

async function timeSql(q: () => Promise<unknown>, reps = 50) {
  await q();
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) await q();
  return +((performance.now() - t0) / reps).toFixed(2);
}

test("speed as an agency grows to many client accounts", async ({ page, request }) => {
  test.setTimeout(120 * 60_000);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Scale");
  const mcp = await connect(page, request);
  const funnel = await mcp<{ id: string }>("create_paid_vsl_funnel", { sub_account_id: sub, name: "Scale VSL", price: "₹99", video_url: "https://cdn.e2e.test/vsl.mp4", book_after_minutes: 10, whatsapp_channel: "none" });
  await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnel.id, allow_placeholders: true });
  const domain = `${unique("lt-measured")}.scale.test`;
  await mcp("add_domain", { sub_account_id: sub, hostname: domain });
  await db`update domains set status = 'active' where hostname = ${domain}`;

  const rows: string[] = [];
  const counts: string[] = [];
  for (const total of stages) {
    const seedMs = await grow(agencyId, sub, funnel.id, total);
    const [c] = await db`select (select count(*) from sub_accounts where agency_id = ${agencyId}) subs, (select count(*) from funnels) funnels,
      (select count(*) from pages) pages, (select count(*) from domains) domains, (select count(*) from contacts) contacts,
      (select count(*) from conversations) conversations, (select count(*) from messages) messages, (select count(*) from opportunities) deals,
      (select count(*) from audit_log) audit_rows, pg_size_pretty(pg_database_size(current_database())) db_size`;
    counts.push(`| ${total} | ${c!.subs} | ${c!.funnels} | ${c!.pages} | ${c!.domains} | ${c!.contacts} | ${c!.conversations} | ${c!.messages} | ${c!.deals} | ${c!.audit_rows} | ${c!.db_size} | ${seedMs} |`);
    const label = `${total} acct`;

    // Public pages: random published pages of random accounts on their domains, first and repeat request.
    const targets = await db<{ hostname: string; slug: string; home: boolean }[]>`
      select d.hostname, p.slug, p.id = d.home_page_id as home from domains d join pages p on p.sub_account_id = d.sub_account_id
      where d.status = 'active' and p.published_content is not null and d.agency_id = ${agencyId}
      order by random() limit ${PUBLIC_SAMPLE}`;
    const first: number[] = [];
    const again: number[] = [];
    let bad = 0;
    for (const t of targets) {
      const path = t.home ? "/" : `/${t.slug}`;
      const a = await visit(t.hostname, path);
      const b = await visit(t.hostname, path);
      if (a.status !== 200 || b.status !== 200) bad++;
      first.push(a.ttfb);
      again.push(b.ttfb);
    }
    rows.push(`| ${label} | Public page, first request (${targets.length} random pages) | ${median(first)} | ${p95(first)} | ${bad ? `${bad} not 200` : "all 200"} |`);
    rows.push(`| ${label} | Public page, repeat request | ${median(again)} | ${p95(again)} | |`);

    // The public lookups each visit makes (SECURITY DEFINER functions, as anon would call them).
    const one = targets[0]!;
    const [d] = await db<{ sub_account_id: string }[]>`select sub_account_id from domains where hostname = ${one.hostname}`;
    const resolve = await timeSql(() => db`select * from app.resolve_domain(${one.hostname})`);
    const get = await timeSql(() => db`select * from app.get_published_page(${d!.sub_account_id}::uuid, ${one.slug})`);
    const settings = await timeSql(() => db`select app.domain_settings(${one.hostname})`);
    rows.push(`| ${label} | DB: resolve_domain / get_published_page / domain_settings (ms per call) | ${resolve} / ${get} / ${settings} | | |`);

    // The app's pages (the agency owner, who sees every account).
    const appPages: [string, string][] = [
      ["Agency home (client accounts)", `/agency/${agencyId}`],
      ["Dashboard", `/s/${sub}/dashboard`],
      ["Contacts", `/s/${sub}/contacts`],
      ["Conversations", `/s/${sub}/conversations`],
      ["Channels", `/s/${sub}/conversations/channels`],
      ["Opportunities", `/s/${sub}/opportunities`],
      ["Funnels", `/s/${sub}/funnels`],
      ["Pages", `/s/${sub}/pages`],
    ];
    for (const [name, url] of appPages) {
      await load(page, url); // warm up
      const got = [];
      for (let i = 0; i < runs; i++) got.push(await load(page, url));
      rows.push(`| ${label} | App: ${name} (TTFB / full HTML / content) | ${median(got.map((g) => g.ttfb))} / ${median(got.map((g) => g.html))} / ${median(got.map((g) => g.content))} | | |`);
    }
    // Switching tabs inside the app (soft navigation): Conversations → Channels → Pages → Contacts → Opportunities.
    const hops = ["conversations/channels", "pages", "contacts", "opportunities", "funnels"];
    const soft: Record<string, number[]> = {};
    for (let i = 0; i < runs; i++) {
      await load(page, `/s/${sub}/conversations`);
      await page.waitForTimeout(1000);
      for (const hop of hops) {
        const link = page.locator(`a[href="/s/${sub}/${hop}"]`).first();
        if (!(await link.count())) continue;
        await link.hover();
        const t0 = await page.evaluate(() => performance.now());
        await link.click();
        await page.waitForURL(new RegExp(`/s/${sub}/${hop}$`), { timeout: 60_000 });
        (soft[hop] ??= []).push((await shownAt(page)) - Math.round(t0));
        await page.waitForTimeout(300);
      }
    }
    for (const hop of hops) if (soft[hop]) rows.push(`| ${label} | Tab switch → ${hop} (time to content) | ${median(soft[hop]!)} | ${p95(soft[hop]!)} | |`);

    // One run of the background jobs, as pg_cron does every minute.
    const t0 = performance.now();
    await tick();
    rows.push(`| ${label} | Background jobs tick (ms) | ${Math.round(performance.now() - t0)} | | |`);
  }
  console.log(
    [
      "",
      "| Stage | Accounts | Funnels | Pages | Domains | Contacts | Conversations | Messages | Deals | Audit rows | DB size | Seed ms |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|",
      ...counts,
      "",
      "| Stage | Measure | p50 ms (or values) | p95 ms | Note |",
      "|---|---|---|---|---|",
      ...rows,
      "",
    ].join("\n"),
  );
});
