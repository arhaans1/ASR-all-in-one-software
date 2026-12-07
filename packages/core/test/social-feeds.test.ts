import { socialAccounts, socialSettings, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { checkSocialFeedNow, createAgency, createSubAccount, deleteSocialFeed, encryptSecret, fetchFeed, listSocialFeedItems, listSocialFeeds, parseFeed, runSocialFeeds, saveSocialFeed } from "../src";

// Social planner RSS feeds (0631–0632, docs/SOCIAL.md "RSS feeds").
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let writer: string;
let agencyId: string;
let subAccountId: string;
let fb: string;
let ig: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

const rss = (items: { id: string; title: string; date: string }[]) => `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Smile Dental blog</title><link>https://blog.example.com</link>
${items.map((i) => `<item><title><![CDATA[${i.title}]]></title><link>https://blog.example.com/${i.id}</link><guid isPermaLink="false">${i.id}</guid>
<description>&lt;p&gt;All about &lt;b&gt;${i.title}&lt;/b&gt; &amp;amp; more.&lt;/p&gt;</description><pubDate>${i.date}</pubDate></item>`).join("\n")}
</channel></rss>`;

/** A fake web: each URL's answer; public DNS for every host except *.internal-test. */
let pages: Record<string, { status?: number; body?: string; location?: string }> = {};
const deps = {
  lookup: async (host: string) => (host.startsWith("private.") ? ["10.0.0.5"] : ["93.184.216.34"]),
  fetch: (async (input: string | URL | Request) => {
    const url = String(input);
    const p = pages[url];
    if (!p) return new Response("not found", { status: 404 });
    return new Response(p.body ?? "", { status: p.status ?? 200, headers: p.location ? { location: p.location } : {} });
  }) as typeof fetch,
};
const due = () => t.admin.execute(sql`update social_feeds set next_check_at = now() - interval '1 minute'`);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  writer = await t.createUser("writer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.execute(sql`update sub_accounts set timezone = 'Asia/Kolkata' where id = ${subAccountId}`);
  const token = encryptSecret("page-token-111");
  const [a, b] = await t.admin
    .insert(socialAccounts)
    .values([
      { agencyId, subAccountId, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: token, connectedBy: owner },
      { agencyId, subAccountId, platform: "instagram", externalId: "333", pageId: "111", name: "smiledental", encryptedToken: token, connectedBy: owner },
    ])
    .returning({ id: socialAccounts.id });
  fb = a!.id;
  ig = b!.id;
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: writer, role: "user", modules: ["social"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("RSS and Atom parsing", () => {
  it("reads RSS items (CDATA, escaped HTML, dates) and Atom entries", () => {
    const f = parseFeed(rss([{ id: "a1", title: "Braces at 40 & beyond", date: "Mon, 07 Dec 2026 04:30:00 GMT" }]));
    expect(f.title).toBe("Smile Dental blog");
    expect(f.items).toEqual([{ guid: "a1", title: "Braces at 40 & beyond", link: "https://blog.example.com/a1", summary: "All about Braces at 40 & beyond & more.", publishedAt: "2026-12-07T04:30:00.000Z" }]);
    const atom = parseFeed(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Clinic news</title>
      <entry><title type="html">New &amp;amp; improved</title><id>tag:clinic,2026:1</id><link rel="alternate" href="https://clinic.example.com/new"/>
      <link rel="edit" href="https://clinic.example.com/edit/1"/><updated>2026-12-06T10:00:00+05:30</updated><summary>Short</summary></entry></feed>`);
    expect(atom).toEqual({ title: "Clinic news", items: [{ guid: "tag:clinic,2026:1", title: "New & improved", link: "https://clinic.example.com/new", summary: "Short", publishedAt: "2026-12-06T04:30:00.000Z" }] });
    expect(() => parseFeed("<html><body>Hello</body></html>")).toThrow("isn't an RSS or Atom feed");
  });

  it("only reads public https addresses, checking redirects again", async () => {
    pages = {
      "https://blog.example.com/feed": { body: rss([]) },
      "https://blog.example.com/old": { status: 301, location: "https://private.example.com/feed" },
    };
    await expect(fetchFeed("http://blog.example.com/feed", deps)).rejects.toThrow("Only https://");
    await expect(fetchFeed("https://private.example.com/feed", deps)).rejects.toThrow("isn't public");
    await expect(fetchFeed("https://blog.example.com/old", deps)).rejects.toThrow("isn't public");
    await expect(fetchFeed("https://blog.example.com/missing", deps)).rejects.toThrow("HTTP 404");
    expect((await fetchFeed("https://blog.example.com/feed", deps)).title).toBe("Smile Dental blog");
  });
});

describe("Social planner RSS feeds", () => {
  it("remembers what's there, then turns new items into drafts", async () => {
    pages = { "https://blog.example.com/feed": { body: rss([{ id: "old", title: "Old post", date: "Sun, 01 Nov 2026 04:30:00 GMT" }]) } };
    const id = await as(owner, (tx) => saveSocialFeed(tx, scope(), null, { url: "https://blog.example.com/feed", accountIds: [fb, ig], action: "draft" }, deps));
    const [feed] = await as(owner, (tx) => listSocialFeeds(tx, subAccountId));
    expect(feed).toMatchObject({ id, name: "Smile Dental blog", action: "draft", postAt: null, template: "{{title}}\n\n{{link}}", active: true, checkedAt: null });
    await expect(as(owner, (tx) => saveSocialFeed(tx, scope(), null, { url: "https://blog.example.com/feed" }, deps))).rejects.toThrow("already added");

    expect(await runSocialFeeds(run, deps)).toEqual({ feeds: 1, posts: 0, failed: 0 });
    expect(await as(owner, (tx) => listSocialFeedItems(tx, subAccountId, id))).toMatchObject([{ title: "Old post", status: "seen", postId: null }]);
    // Not due again for an hour.
    expect(await runSocialFeeds(run, deps)).toEqual({ feeds: 0, posts: 0, failed: 0 });

    pages["https://blog.example.com/feed"] = { body: rss([{ id: "new", title: "Whitening myths", date: "Mon, 07 Dec 2026 04:30:00 GMT" }, { id: "old", title: "Old post", date: "Sun, 01 Nov 2026 04:30:00 GMT" }]) };
    await as(owner, (tx) => checkSocialFeedNow(tx, subAccountId, id));
    expect(await runSocialFeeds(run, deps)).toEqual({ feeds: 1, posts: 1, failed: 0 });
    const [post] = await t.admin.execute<{ status: string; body: string; created_by: string; targets: number }>(sql`select p.status, p.body, p.created_by, (select count(*)::int from social_post_targets x where x.post_id = p.id) as targets from social_posts p join social_feed_items i on i.post_id = p.id where i.feed_id = ${id}`);
    expect(post).toEqual({ status: "draft", body: "Whitening myths\n\nhttps://blog.example.com/new", created_by: owner, targets: 2 });
    expect((await as(owner, (tx) => listSocialFeeds(tx, subAccountId)))[0]!.postsMade).toBe(1);
    await as(owner, (tx) => deleteSocialFeed(tx, subAccountId, id));
  });

  it("schedules one a day at the feed's time, or sends them for approval; Facebook only", async () => {
    pages = { "https://news.example.com/rss": { body: rss([]) } };
    await expect(as(owner, (tx) => saveSocialFeed(tx, scope(), null, { url: "https://news.example.com/rss", accountIds: [fb, ig], action: "schedule" }, deps))).rejects.toThrow("only make drafts for Instagram");
    const id = await as(owner, (tx) => saveSocialFeed(tx, scope(), null, { name: "News", url: "https://news.example.com/rss", accountIds: [fb], action: "schedule", postAt: "10:00", template: "New on the blog: {{title}} {{link}}\n{{summary}}" }, deps));
    await runSocialFeeds(run, deps);
    const items = Array.from({ length: 7 }, (_, i) => ({ id: `n${i}`, title: `Tip ${i}`, date: `Mon, 0${i + 1} Dec 2026 04:30:00 GMT` }));
    pages["https://news.example.com/rss"] = { body: rss(items) };
    await due();
    expect(await runSocialFeeds(run, deps)).toMatchObject({ posts: 5 });
    const posts = await t.admin.execute<{ title: string; status: string; at: string; body: string }>(sql`select i.title, p.status, to_char(p.scheduled_at at time zone 'Asia/Kolkata', 'HH24:MI') as at, p.body from social_feed_items i join social_posts p on p.id = i.post_id where i.feed_id = ${id} order by p.scheduled_at`);
    expect(posts.map((p) => p.title)).toEqual(["Tip 2", "Tip 3", "Tip 4", "Tip 5", "Tip 6"]);
    expect(new Set(posts.map((p) => `${p.status} ${p.at}`))).toEqual(new Set(["scheduled 10:00"]));
    expect(posts[0]!.body).toBe("New on the blog: Tip 2 https://blog.example.com/n2\nAll about Tip 2 & more.");
    const days = (await t.admin.execute<{ days: number }>(sql`select count(distinct (p.scheduled_at at time zone 'Asia/Kolkata')::date)::int as days from social_feed_items i join social_posts p on p.id = i.post_id where i.feed_id = ${id}`))[0]!.days;
    expect(days).toBe(5);
    const skipped = (await as(owner, (tx) => listSocialFeedItems(tx, subAccountId, id))).filter((i) => i.status === "skipped");
    expect(skipped.map((i) => i.title).sort()).toEqual(["Tip 0", "Tip 1"]);
    expect(skipped[0]!.note).toMatch(/only the newest 5/);

    // The account asks for approval: scheduled feeds' posts wait for it.
    await t.admin.insert(socialSettings).values({ agencyId, subAccountId, requireApproval: true });
    pages["https://news.example.com/rss"] = { body: rss([...items, { id: "n9", title: "Tip 9", date: "Mon, 07 Dec 2026 06:30:00 GMT" }]) };
    await due();
    await runSocialFeeds(run, deps);
    const [waiting] = await t.admin.execute<{ status: string; approval_status: string }>(sql`select p.status, p.approval_status from social_feed_items i join social_posts p on p.id = i.post_id where i.guid = 'n9'`);
    expect(waiting).toEqual({ status: "pending_approval", approval_status: "pending" });
    const [alert] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from team_notifications where kind = 'social_approval_requested'`);
    expect(alert!.n).toBeGreaterThan(0);
  });

  it("records read problems and guards the tables", async () => {
    pages = { "https://broken.example.com/feed": { body: rss([]) } };
    const id = await as(owner, (tx) => saveSocialFeed(tx, scope(), null, { url: "https://broken.example.com/feed", accountIds: [fb] }, deps));
    await expect(as(owner, (tx) => saveSocialFeed(tx, scope(), null, { url: "https://nothing.example.com/feed" }, deps))).rejects.toThrow("Couldn't read that feed: The feed answered HTTP 404.");
    pages = {};
    await due();
    expect((await runSocialFeeds(run, deps)).failed).toBeGreaterThanOrEqual(1);
    expect((await as(owner, (tx) => listSocialFeeds(tx, subAccountId))).find((f) => f.id === id)!.lastError).toBe("The feed answered HTTP 404.");

    const [g] = await t.admin.execute<Record<string, boolean>>(sql`select
      has_function_privilege('authenticated', 'app.social_feed_record(uuid, jsonb, text)', 'execute') as auth_record,
      has_function_privilege('app_service', 'app.social_feed_record(uuid, jsonb, text)', 'execute') as svc_record,
      has_function_privilege('authenticated', 'app.social_feeds_due(int)', 'execute') as auth_due,
      has_table_privilege('authenticated', 'public.social_feed_items', 'insert') as items_insert,
      has_column_privilege('authenticated', 'public.social_feeds', 'posts_made', 'update') as posts_made,
      has_column_privilege('authenticated', 'public.social_feeds', 'checked_at', 'update') as checked_at`);
    expect(g).toEqual({ auth_record: false, svc_record: true, auth_due: false, items_insert: false, posts_made: false, checked_at: false });
    // What people put in the protected columns is replaced.
    const [own] = await as(owner, (tx) => tx.execute<{ created_by: string; posts_made: number; checked: boolean }>(sql`insert into social_feeds (agency_id, sub_account_id, name, url, created_by, posts_made, checked_at) values (${agencyId}, ${subAccountId}, 'x', 'https://x.example.com/feed', ${writer}, 99, now()) returning created_by, posts_made, checked_at is not null as checked`));
    expect(own).toEqual({ created_by: owner, posts_made: 0, checked: false });
    // "Check now" can't push the check later.
    await as(owner, (tx) => tx.execute(sql`update social_feeds set next_check_at = now() + interval '10 days' where id = ${id}`));
    const [r] = await t.admin.execute<{ later: boolean }>(sql`select next_check_at > now() + interval '2 hours' as later from social_feeds where id = ${id}`);
    expect(r!.later).toBe(false);
  });
});
