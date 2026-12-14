import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService } from "../src/client";
import { agencies, appointments, calendars, domains, pages, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Edge cache of published pages (migration 0844): changes to what a live page shows mark the account's cache tag, the
 * tick claims the marked tags (app_service only), and nobody else can read or change the queue.
 */
let t: TestDb;
let sub: string;
let agency: string;

const claim = () => withService(t.admin, async (tx) => (await tx.execute<{ tag: string }>(sql`select * from app.public_cache_claim(100) as tag`)).map((r) => r.tag).sort());

beforeAll(async () => {
  t = await createTestDb();
  const [a] = await t.admin.insert(agencies).values({ name: "Cache agency", slug: "cache-agency" }).returning();
  agency = a!.id;
  const [s] = await t.admin.insert(subAccounts).values({ agencyId: agency, name: "Cache client" }).returning();
  sub = s!.id;
  await claim();
});

afterAll(async () => {
  await t?.cleanup();
});

describe("public cache tags", () => {
  it("publishing a page marks the account; draft saves don't", async () => {
    const [p] = await t.admin.insert(pages).values({ agencyId: agency, subAccountId: sub, title: "Home", slug: "home", content: { sections: [] } }).returning();
    expect(await claim()).toEqual([`site:${sub}`]);
    await t.admin.execute(sql`update public.pages set content = '{"sections":[{"type":"text"}]}'::jsonb where id = ${p!.id}`);
    expect(await claim()).toEqual([]);
    await t.admin.execute(sql`update public.pages set published_content = content, published_at = now() where id = ${p!.id}`);
    expect(await claim()).toEqual([`site:${sub}`]);
    await t.admin.execute(sql`update public.pages set slug = 'start' where id = ${p!.id}`);
    expect(await claim()).toEqual([`site:${sub}`]);
  });

  it("a domain change marks the account and the old and new host", async () => {
    const [d] = await t.admin.insert(domains).values({ agencyId: agency, subAccountId: sub, hostname: "lp.example.com" }).returning();
    expect(await claim()).toEqual(["domain:lp.example.com", `site:${sub}`]);
    await t.admin.execute(sql`update public.domains set hostname = 'go.example.com' where id = ${d!.id}`);
    expect(await claim()).toEqual(["domain:go.example.com", "domain:lp.example.com", `site:${sub}`]);
    await t.admin.execute(sql`delete from public.domains where id = ${d!.id}`);
    expect(await claim()).toEqual(["domain:go.example.com", `site:${sub}`]);
  });

  it("a domain's background check and a booking's bookkeeping don't refresh the pages; real changes do (1400)", async () => {
    const [d] = await t.admin.insert(domains).values({ agencyId: agency, subAccountId: sub, hostname: "check.example.com" }).returning();
    await claim();
    await t.admin.execute(sql`update public.domains set status_detail = 'Waiting for DNS', verification = '[{"type":"TXT"}]'::jsonb, checked_at = now() where id = ${d!.id}`);
    expect(await claim()).toEqual([]);
    await t.admin.execute(sql`update public.domains set status = 'active' where id = ${d!.id}`);
    expect(await claim()).toEqual(["domain:check.example.com", `site:${sub}`]);
    await t.admin.execute(sql`delete from public.domains where id = ${d!.id}`);
    await claim();

    const [cal] = await t.admin.insert(calendars).values({ agencyId: agency, subAccountId: sub, name: "Calls" }).returning();
    const starts = new Date(Date.now() + 86_400_000);
    const [ap] = await t.admin.insert(appointments).values({ agencyId: agency, subAccountId: sub, calendarId: cal!.id, startsAt: starts, endsAt: new Date(starts.getTime() + 1_800_000) }).returning();
    expect(await claim()).toEqual([`site:${sub}`]);
    await t.admin.execute(sql`update public.appointments set reminders_sent = reminders_sent, external_checked_at = now(), external_event_id = 'evt_1', meeting_url = 'https://meet.example.com/x', notes = 'Bring slides' where id = ${ap!.id}`);
    expect(await claim()).toEqual([]);
    await t.admin.execute(sql`update public.appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = ${ap!.id}`);
    expect(await claim()).toEqual([`site:${sub}`]);
    await t.admin.execute(sql`update public.appointments set status = 'cancelled' where id = ${ap!.id}`);
    expect(await claim()).toEqual([`site:${sub}`]);
  });

  it("each tag is queued once and claimed once", async () => {
    await t.admin.execute(sql`update public.sub_accounts set name = 'Renamed' where id = ${sub}`);
    await t.admin.execute(sql`update public.sub_accounts set name = 'Renamed again' where id = ${sub}`);
    expect(await claim()).toEqual([`site:${sub}`]);
    expect(await claim()).toEqual([]);
  });

  it("only app_service can claim; visitors can't read the queue", async () => {
    await t.admin.execute(sql`update public.sub_accounts set name = 'Once more' where id = ${sub}`);
    const anonClaim = withAnon(t.admin, (tx) => tx.execute(sql`select * from app.public_cache_claim(10)`)).then(
      () => "ok",
      () => "denied",
    );
    expect(await anonClaim).toBe("denied");
    const anonRead = withAnon(t.admin, (tx) => tx.execute(sql`select * from app.public_cache_dirty`)).then(
      () => "ok",
      () => "denied",
    );
    expect(await anonRead).toBe("denied");
    expect(await claim()).toEqual([`site:${sub}`]);
  });

  it("visitors can ask whether a page is in a running split test", async () => {
    const [p] = await t.admin.insert(pages).values({ agencyId: agency, subAccountId: sub, title: "Offer", slug: "offer", content: { sections: [] } }).returning();
    const running = () => withAnon(t.admin, async (tx) => (await tx.execute<{ r: boolean }>(sql`select app.page_ab_running(${p!.id}::uuid) as r`))[0]!.r);
    expect(await running()).toBe(false);
  });

  it("lists the live addresses to warm: verified domains and published pages only (app_service only)", async () => {
    const other = (await t.admin.insert(subAccounts).values({ agencyId: agency, name: "Other client" }).returning())[0]!.id;
    const [home] = await t.admin.insert(pages).values({ agencyId: agency, subAccountId: sub, title: "Landing", slug: "landing", content: { sections: [] }, publishedContent: { sections: [] }, publishedAt: new Date() }).returning();
    await t.admin.insert(pages).values({ agencyId: agency, subAccountId: sub, title: "Draft", slug: "draft-only", content: { sections: [] } });
    await t.admin.insert(pages).values({ agencyId: agency, subAccountId: other, title: "Theirs", slug: "theirs", content: { sections: [] }, publishedContent: { sections: [] }, publishedAt: new Date() });
    await t.admin.insert(domains).values({ agencyId: agency, subAccountId: sub, hostname: "warm.example.com", status: "active", homePageId: home!.id });
    await t.admin.insert(domains).values({ agencyId: agency, subAccountId: sub, hostname: "pending.example.com" });
    await t.admin.insert(domains).values({ agencyId: agency, subAccountId: other, hostname: "other.example.com", status: "active" });
    const targets = () =>
      withService(t.admin, async (tx) =>
        (await tx.execute<{ hostname: string; slug: string; home: boolean }>(sql`select * from app.public_warm_targets(array[${sub}]::uuid[], 50)`)).map((r) => `${r.hostname}/${r.home ? "" : r.slug}`).sort(),
      );
    const got = await targets();
    expect(got).toContain("warm.example.com/");
    expect(got.every((x) => x.startsWith("warm.example.com/"))).toBe(true);
    expect(got).not.toContain("warm.example.com/draft-only");
    const anon = withAnon(t.admin, (tx) => tx.execute(sql`select * from app.public_warm_targets(array[${sub}]::uuid[], 5)`)).then(
      () => "ok",
      () => "denied",
    );
    expect(await anon).toBe("denied");
    await claim();
  });

  it("warms every live address after a deploy, once per deployment (app_service only)", async () => {
    // The pages and domains from the test above: every account's live addresses, drafts and pending domains left out.
    const all = await withService(t.admin, async (tx) =>
      (await tx.execute<{ hostname: string; slug: string; home: boolean }>(sql`select * from app.public_warm_all(500)`)).map((r) => `${r.hostname}/${r.home ? "" : r.slug}`).sort(),
    );
    expect(all).toContain("warm.example.com/");
    expect(all).toContain("other.example.com/theirs");
    expect(all.some((x) => x.startsWith("pending.example.com") || x.endsWith("/draft-only"))).toBe(false);
    const claimDeploy = (id: string) => withService(t.admin, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.deploy_warm_claim(${id}) as ok`))[0]!.ok);
    expect(await claimDeploy("dpl_a")).toBe(true);
    expect(await claimDeploy("dpl_a")).toBe(false);
    expect(await claimDeploy("dpl_b")).toBe(true);
    expect(await claimDeploy("dpl_b")).toBe(false);
    const denied = (q: ReturnType<typeof sql>) => withAnon(t.admin, (tx) => tx.execute(q)).then(() => "ok", () => "denied");
    expect(await denied(sql`select app.deploy_warm_claim('dpl_c')`)).toBe("denied");
    expect(await denied(sql`select * from app.public_warm_all(5)`)).toBe("denied");
    expect(await denied(sql`select * from app.deploy_warm`)).toBe("denied");
  });

  it("warms app addresses (/p) of built pages in accounts without an active domain (0849, app_service only)", async () => {
    const noDomain = (await t.admin.insert(subAccounts).values({ agencyId: agency, name: "No domain client" }).returning())[0]!.id;
    const live = { sections: [] };
    await t.admin.insert(pages).values({ agencyId: agency, subAccountId: noDomain, title: "Webinar", slug: "webinar", content: live, publishedContent: live, publishedAt: new Date() });
    await t.admin.insert(pages).values({ agencyId: agency, subAccountId: noDomain, title: "Site", slug: "site", content: { html: "<p>x</p>", sections: [] }, publishedContent: { html: "<p>x</p>", sections: [] }, publishedAt: new Date() });
    await t.admin.insert(pages).values({ agencyId: agency, subAccountId: noDomain, title: "Draft", slug: "draft", content: live });
    const list = (ids: string[] | null) =>
      withService(t.admin, async (tx) =>
        (await tx.execute<{ sub_account_id: string; slug: string }>(ids ? sql`select * from app.public_warm_app_pages(${`{${ids.join(",")}}`}::uuid[], 50)` : sql`select * from app.public_warm_app_pages(null, 500)`)).map((r) => `${r.sub_account_id}/${r.slug}`).sort(),
      );
    // Website pages are drawn per visit there, drafts aren't live, and an account with a domain is visited on it.
    expect(await list([noDomain, sub])).toEqual([`${noDomain}/webinar`]);
    const all = await list(null);
    expect(all).toContain(`${noDomain}/webinar`);
    expect(all.some((x) => x.startsWith(sub))).toBe(false);
    const denied = withAnon(t.admin, (tx) => tx.execute(sql`select * from app.public_warm_app_pages(null, 5)`)).then(() => "ok", () => "denied");
    expect(await denied).toBe("denied");
    await claim();
  });
});
