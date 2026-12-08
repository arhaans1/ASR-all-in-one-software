import { socialAccounts, socialFeedItems, socialFeeds, type UserTx } from "@asr/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { checkWebhookUrl, type Lookup } from "./webhook-out";

/**
 * RSS feeds in the social planner (docs/SOCIAL.md "RSS feeds"; GoHighLevel's RSS posting): about once an hour the jobs
 * tick reads each feed and every new item becomes a post for the feed's accounts (a draft, sent for approval or
 * scheduled). Feeds are read from public https addresses only, redirects are checked again, at most 2 MB, 10 seconds.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string; userId: string };
export type FeedDeps = { fetch?: typeof fetch; lookup?: Lookup };

export const SOCIAL_FEED_ACTIONS = { draft: "Save as drafts", approval: "Send for approval", schedule: "Schedule" } as const;
export type SocialFeedAction = keyof typeof SOCIAL_FEED_ACTIONS;
export const SOCIAL_FEED_DEFAULT_TEMPLATE = "{{title}}\n\n{{link}}";
const MAX_FEED_BYTES = 2 * 1024 * 1024;

export type FeedItem = { guid: string; title: string; link: string | null; summary: string; publishedAt: string | null };
export type ParsedFeed = { title: string; items: FeedItem[] };

// ── Parsing (RSS 2.0, RSS 1.0 / RDF and Atom) ─────────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The text of an element: CDATA kept, tags removed (also HTML that was escaped in a description), entities decoded. */
function textOf(raw: string | undefined): string {
  if (!raw) return "";
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c: string) => c);
  s = s.replace(/<[^>]*>/g, " ");
  // Descriptions often carry escaped HTML ("&lt;p&gt;… &amp;amp; …"): decode, drop those tags, decode once more.
  s = decodeEntities(decodeEntities(s).replace(/<\/?[a-z][^>]*>/gi, " "));
  return s.replace(/\s+/g, " ").trim();
}

function element(block: string, name: string): string | undefined {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i");
  return re.exec(block)?.[1];
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? "") : null;
}

function cleanLink(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!/^https?:\/\//i.test(v) || v.length > 2000) return null;
  try {
    return new URL(v).toString();
  } catch {
    return null;
  }
}

function isoDate(value: string): string | null {
  const t = Date.parse(value.trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Reads an RSS or Atom document; throws a UserFacingError when it isn't one. At most 100 items. */
export function parseFeed(xml: string): ParsedFeed {
  const body = xml.replace(/<!--[\s\S]*?-->/g, "");
  const atom = /<feed[\s>]/i.test(body) && !/<rss[\s>]/i.test(body);
  if (!atom && !/<(rss|rdf:RDF)[\s>]/i.test(body)) throw new UserFacingError("That address isn't an RSS or Atom feed.");
  const blocks = [...body.matchAll(atom ? /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi : /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map((m) => m[1]!).slice(0, 100);
  const head = body.replace(atom ? /<entry[\s\S]*$/i : /<item[\s\S]*$/i, "");
  const title = textOf(element(head, "title")).slice(0, 100);
  const items: FeedItem[] = [];
  for (const b of blocks) {
    let link: string | null;
    if (atom) {
      const links = [...b.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
      const alt = links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate") ?? links[0];
      link = cleanLink(alt ? attr(alt, "href") : null);
    } else {
      link = cleanLink(textOf(element(b, "link"))) ?? cleanLink(textOf(element(b, "guid")));
    }
    const itemTitle = textOf(element(b, "title")).slice(0, 500);
    const guid = (textOf(element(b, atom ? "id" : "guid")) || link || itemTitle).slice(0, 500);
    if (!guid) continue;
    const summaryRaw = atom ? (element(b, "summary") ?? element(b, "content")) : (element(b, "description") ?? element(b, "content:encoded"));
    let summary = textOf(summaryRaw);
    if (summary.length > 300) summary = `${summary.slice(0, 297).replace(/\s+\S*$/, "")}…`;
    const dateRaw = atom ? (element(b, "published") ?? element(b, "updated")) : (element(b, "pubDate") ?? element(b, "dc:date"));
    items.push({ guid, title: itemTitle, link, summary, publishedAt: dateRaw ? isoDate(textOf(dateRaw)) : null });
  }
  return { title, items };
}

// ── Fetching ────────────────────────────────────────────────────────────────────────────────────────────────────

async function readText(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      await reader.cancel().catch(() => {});
      throw new UserFacingError("The feed is larger than 2 MB.");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Downloads and reads a feed (public https only; up to 3 redirects, each checked again). Throws UserFacingError. */
export async function fetchFeed(url: string, deps: FeedDeps = {}): Promise<ParsedFeed> {
  const f = deps.fetch ?? fetch;
  let current = url;
  for (let hop = 0; hop <= 3; hop++) {
    const problem = await checkWebhookUrl(current, deps.lookup);
    if (problem) throw new UserFacingError(`${problem}.`);
    let res: Response;
    try {
      res = await f(current, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5", "user-agent": "ASR-All-in-One-Feeds/1.0" } });
    } catch (error) {
      const name = (error as Error).name;
      throw new UserFacingError(name === "TimeoutError" || name === "AbortError" ? "The feed didn't answer within 10 seconds." : "Couldn't connect to the feed.");
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) throw new UserFacingError(`The feed answered HTTP ${res.status}.`);
      current = new URL(next, current).toString();
      continue;
    }
    if (!res.ok) throw new UserFacingError(`The feed answered HTTP ${res.status}.`);
    return parseFeed(await readText(res));
  }
  throw new UserFacingError("The feed redirects too many times.");
}

// ── The jobs tick ───────────────────────────────────────────────────────────────────────────────────────────────

/** Reads the feeds that are due and turns new items into posts. Never throws for one feed's problem. */
export async function runSocialFeeds(run: Run, deps: FeedDeps = {}, opts: { limit?: number; deadline?: number } = {}) {
  const out = { feeds: 0, posts: 0, failed: 0 };
  const due = await run((tx) => tx.execute<{ id: string; url: string }>(sql`select * from app.social_feeds_due(${opts.limit ?? 10})`));
  for (const feed of due) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    let items: FeedItem[] | null = null;
    let error: string | null = null;
    try {
      items = (await fetchFeed(feed.url, deps)).items;
    } catch (e) {
      if (!(e instanceof UserFacingError)) console.error("social feed read failed", e instanceof Error ? e.name : "error");
      error = e instanceof UserFacingError ? e.message : "Couldn't read the feed.";
      out.failed += 1;
    }
    const payload = items?.map((i) => ({ guid: i.guid, title: i.title, link: i.link, summary: i.summary, published_at: i.publishedAt })) ?? null;
    const [r] = await run((tx) => tx.execute<{ made: number }>(sql`select app.social_feed_record(${feed.id}::uuid, ${payload ? JSON.stringify(payload) : null}::jsonb, ${error}) as made`));
    out.feeds += 1;
    out.posts += Number(r?.made ?? 0);
  }
  return out;
}

// ── For people (RLS) ────────────────────────────────────────────────────────────────────────────────────────────

const feedInput = z.object({
  name: z.string().trim().max(100).optional().default(""),
  url: z.string().trim().min(1, "Add the feed's address.").max(1000, "That address is too long.").url("That isn't a web address."),
  accountIds: z.array(z.string().uuid()).max(30).default([]),
  action: z.enum(["draft", "approval", "schedule"]).default("draft"),
  postAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time like 10:00.").nullable().optional().default(null),
  template: z.string().max(2000, "Keep the text under 2,000 characters.").optional().default(SOCIAL_FEED_DEFAULT_TEMPLATE),
  active: z.boolean().default(true),
});
export type SocialFeedInput = z.input<typeof feedInput>;

export type SocialFeedRow = {
  id: string;
  name: string;
  url: string;
  accountIds: string[];
  action: SocialFeedAction;
  postAt: string | null;
  template: string;
  active: boolean;
  checkedAt: Date | null;
  nextCheckAt: Date;
  lastError: string | null;
  postsMade: number;
};

function mapFeedError(error: unknown): never {
  if (error instanceof UserFacingError) throw error;
  const cause = (error as { cause?: { code?: string; message?: string; constraint?: string; constraint_name?: string } }).cause;
  if (cause?.code === "23505" && (cause.constraint_name ?? cause.constraint) === "social_feeds_url_key") throw new UserFacingError("This feed is already added.");
  if (cause?.code === "23514" && cause.message && !/violates check constraint/.test(cause.message)) throw new UserFacingError(cause.message);
  if (cause?.code === "42501") throw new UserFacingError("You don't have permission to do that.");
  throw error;
}

export async function listSocialFeeds(tx: UserTx, subAccountId: string): Promise<SocialFeedRow[]> {
  const rows = await tx.select().from(socialFeeds).where(eq(socialFeeds.subAccountId, subAccountId)).orderBy(socialFeeds.name);
  return rows.map((r) => ({ id: r.id, name: r.name, url: r.url, accountIds: r.accountIds, action: r.action as SocialFeedAction, postAt: r.postAt, template: r.template, active: r.active, checkedAt: r.checkedAt, nextCheckAt: r.nextCheckAt, lastError: r.lastError, postsMade: r.postsMade }));
}

/**
 * Adds a feed (id null) or changes one. The address is read first, so a wrong one is caught now; the feed's own title
 * is the name when none is given. Instagram can only get drafts (posts there need a picture).
 */
export async function saveSocialFeed(tx: UserTx, scope: Scope, id: string | null, input: SocialFeedInput, deps: FeedDeps = {}): Promise<string> {
  const d = feedInput.parse(input);
  if (!/^https:\/\//i.test(d.url)) throw new UserFacingError("Use the feed's https:// address.");
  if (d.action !== "draft" && !d.accountIds.length) throw new UserFacingError("Pick the accounts to post to.");
  if (d.action !== "draft" && d.accountIds.length) {
    const ig = await tx.select({ id: socialAccounts.id }).from(socialAccounts).where(and(eq(socialAccounts.subAccountId, scope.subAccountId), eq(socialAccounts.platform, "instagram"), inArray(socialAccounts.id, d.accountIds)));
    if (ig.length) throw new UserFacingError("Instagram posts need a picture, so a feed can only make drafts for Instagram.");
  }
  const template = d.template.trim() || SOCIAL_FEED_DEFAULT_TEMPLATE;
  if (!/\{\{\s*(title|link|summary)\s*\}\}/.test(template)) throw new UserFacingError("Put {{title}}, {{link}} or {{summary}} in the post's text.");
  let name = d.name;
  const existing = id ? (await tx.select({ url: socialFeeds.url }).from(socialFeeds).where(and(eq(socialFeeds.id, id), eq(socialFeeds.subAccountId, scope.subAccountId))))[0] : null;
  if (id && !existing) throw new UserFacingError("That feed doesn't exist.");
  if (!existing || existing.url !== d.url || !name) {
    let feed: ParsedFeed;
    try {
      feed = await fetchFeed(d.url, deps);
    } catch (error) {
      throw new UserFacingError(`Couldn't read that feed: ${error instanceof UserFacingError ? error.message : "something went wrong."}`);
    }
    name ||= feed.title || new URL(d.url).hostname;
  }
  const values = { name: name.slice(0, 100), url: d.url, accountIds: d.accountIds, action: d.action, postAt: d.action === "draft" ? null : d.postAt, template, active: d.active };
  try {
    if (!id) {
      const [row] = await tx.insert(socialFeeds).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...values }).returning({ id: socialFeeds.id });
      return row!.id;
    }
    const rows = await tx.update(socialFeeds).set(values).where(and(eq(socialFeeds.id, id), eq(socialFeeds.subAccountId, scope.subAccountId))).returning({ id: socialFeeds.id });
    if (!rows.length) throw new UserFacingError("You can't change that feed.");
    return id;
  } catch (error) {
    mapFeedError(error);
  }
}

export async function deleteSocialFeed(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.delete(socialFeeds).where(and(eq(socialFeeds.id, id), eq(socialFeeds.subAccountId, subAccountId))).returning({ id: socialFeeds.id }).catch(mapFeedError);
  if (!rows.length) throw new UserFacingError("You can't remove that feed.");
}

/** "Check now": the next jobs tick reads it (within a minute). */
export async function checkSocialFeedNow(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.update(socialFeeds).set({ nextCheckAt: sql`now()` }).where(and(eq(socialFeeds.id, id), eq(socialFeeds.subAccountId, subAccountId), eq(socialFeeds.active, true))).returning({ id: socialFeeds.id }).catch(mapFeedError);
  if (!rows.length) throw new UserFacingError("Turn the feed on first.");
}

export type SocialFeedItemRow = { id: string; title: string; link: string | null; publishedAt: Date | null; status: "seen" | "posted" | "skipped"; postId: string | null; note: string | null; createdAt: Date };

/** A feed's latest items and what became of them. */
export async function listSocialFeedItems(tx: UserTx, subAccountId: string, feedId: string, limit = 30): Promise<SocialFeedItemRow[]> {
  const rows = await tx
    .select({ id: socialFeedItems.id, title: socialFeedItems.title, link: socialFeedItems.link, publishedAt: socialFeedItems.publishedAt, status: socialFeedItems.status, postId: socialFeedItems.postId, note: socialFeedItems.note, createdAt: socialFeedItems.createdAt })
    .from(socialFeedItems)
    .where(and(eq(socialFeedItems.subAccountId, subAccountId), eq(socialFeedItems.feedId, feedId)))
    .orderBy(desc(socialFeedItems.createdAt), desc(socialFeedItems.publishedAt))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows.map((r) => ({ ...r, status: r.status as SocialFeedItemRow["status"] }));
}

/** Turns a feed on or off (on again: it's read at the next jobs tick). */
export async function setSocialFeedActive(tx: UserTx, subAccountId: string, id: string, active: boolean) {
  const rows = await tx.update(socialFeeds).set(active ? { active, nextCheckAt: sql`now()` } : { active }).where(and(eq(socialFeeds.id, id), eq(socialFeeds.subAccountId, subAccountId))).returning({ id: socialFeeds.id }).catch(mapFeedError);
  if (!rows.length) throw new UserFacingError("You can't change that feed.");
}
