import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import type { KbAudience } from "./kb";

/**
 * Finding help articles for a question in the person's own words (docs/SUPPORT.md "Support chat"): the help chat and
 * MCP search. The question's words, plus the app's names for them ("combine records" → merge, duplicate, contact;
 * "landing page" → funnel, website), are each weighted by how rare they are across the articles (so "create" and
 * "new" count for little and "funnel" for a lot), with a bonus when the word is in an article's title. Postgres full
 * text does the matching (stemming: funnel / funnels), as the person (row-level security), published articles only.
 */

/** Words that say nothing about the topic. */
const STOP = new Set(
  (
    "a an and are as at be but by can could did do does doing done for from get got had has have how i if in into is it its " +
    "me my of on or our please should so some than that the their them then there these they this to too up us want was we " +
    "what when where which who why will with would you your yours way ways able need needs anyone something thing things " +
    "same two one also just like know tell show help hi hello thanks thank"
  ).split(" "),
);

/**
 * The app's words for what people call things. Keys are words (or two-word phrases) people use; values are the words
 * the articles use. Kept small and specific: every value should appear in an article's title or headings.
 */
const SYNONYMS: Record<string, string[]> = {
  combine: ["merge", "duplicate"],
  join: ["merge"],
  dedupe: ["merge", "duplicate"],
  deduplicate: ["merge", "duplicate"],
  duplicate: ["merge", "duplicate"],
  duplicates: ["merge", "duplicate"],
  record: ["contact"],
  records: ["contact"],
  customer: ["contact"],
  customers: ["contact"],
  lead: ["contact"],
  leads: ["contact"],
  person: ["contact"],
  people: ["contact"],
  prospect: ["contact"],
  prospects: ["contact"],
  "landing page": ["funnel", "website"],
  "sales page": ["funnel", "page"],
  "squeeze page": ["funnel"],
  "opt in": ["funnel", "form"],
  optin: ["funnel", "form"],
  website: ["funnel", "website"],
  websites: ["funnel", "website"],
  site: ["website", "funnel"],
  webpage: ["page", "funnel"],
  funnel: ["funnel"],
  funnels: ["funnel"],
  email: ["email"],
  mail: ["email"],
  newsletter: ["broadcast", "email"],
  blast: ["broadcast"],
  "bulk email": ["broadcast"],
  campaign: ["broadcast"],
  text: ["conversation", "message"],
  sms: ["conversation", "message"],
  inbox: ["conversation"],
  chat: ["conversation", "chat"],
  dm: ["conversation", "social"],
  wa: ["whatsapp"],
  appointment: ["calendar", "appointment"],
  appointments: ["calendar", "appointment"],
  booking: ["calendar", "booking"],
  bookings: ["calendar", "booking"],
  book: ["calendar", "booking"],
  meeting: ["calendar", "appointment"],
  meetings: ["calendar", "appointment"],
  schedule: ["calendar"],
  deal: ["opportunity", "pipeline"],
  deals: ["opportunity", "pipeline"],
  pipeline: ["opportunity", "pipeline"],
  stage: ["pipeline"],
  invoice: ["invoice", "document"],
  invoices: ["invoice", "document"],
  bill: ["invoice", "payment"],
  quote: ["estimate", "proposal"],
  quotation: ["estimate", "proposal"],
  estimate: ["estimate"],
  proposal: ["proposal"],
  contract: ["contract", "document"],
  pay: ["payment"],
  checkout: ["payment", "checkout"],
  charge: ["payment"],
  refund: ["refund", "payment"],
  subscription: ["subscription", "payment"],
  stripe: ["payment", "stripe"],
  razorpay: ["payment", "razorpay"],
  product: ["product", "payment"],
  products: ["product", "payment"],
  workflow: ["automation", "workflow"],
  workflows: ["automation", "workflow"],
  sequence: ["automation", "sequence"],
  autoresponder: ["automation"],
  "follow up": ["automation"],
  followup: ["automation"],
  drip: ["automation", "sequence"],
  trigger: ["automation", "trigger"],
  course: ["course"],
  lesson: ["course", "lesson"],
  lessons: ["course", "lesson"],
  membership: ["course", "portal"],
  student: ["course", "portal"],
  students: ["course", "portal"],
  group: ["community"],
  forum: ["community"],
  review: ["review", "reputation"],
  reviews: ["review", "reputation"],
  rating: ["review", "reputation"],
  testimonial: ["review", "reputation"],
  survey: ["form", "survey"],
  quiz: ["form", "quiz"],
  questionnaire: ["form"],
  label: ["tag"],
  labels: ["tag"],
  field: ["custom field"],
  fields: ["custom field"],
  property: ["custom field"],
  user: ["team", "user"],
  users: ["team", "user"],
  staff: ["team"],
  employee: ["team"],
  employees: ["team"],
  member: ["team", "member"],
  members: ["team", "member"],
  permission: ["permission", "role"],
  permissions: ["permission", "role"],
  access: ["permission", "role"],
  dns: ["domain"],
  post: ["social", "post"],
  posts: ["social", "post"],
  instagram: ["social", "instagram"],
  facebook: ["social", "facebook"],
  linkedin: ["social"],
  domain: ["domain"],
  domains: ["domain"],
  "custom field": ["custom field"],
  ad: ["meta ads"],
  ads: ["meta ads"],
  advert: ["meta ads"],
  analytics: ["report"],
  stats: ["report"],
  statistics: ["report"],
  file: ["library", "file"],
  files: ["library", "file"],
  image: ["library", "image"],
  images: ["library", "image"],
  upload: ["upload", "library"],
  spreadsheet: ["sheet", "import"],
  csv: ["import", "csv"],
  login: ["sign in"],
  password: ["sign in", "password"],
  "live chat": ["website chat"],
  widget: ["website chat"],
  chatbot: ["website chat", "ai"],
  bot: ["ai"],
  gpt: ["ai"],
  chatgpt: ["ai"],
  signature: ["sign", "signature"],
};

/** Verbs that say what to do, not what it's about: they count, but little ("connect my domain" is about domains). */
const LOW = new Set("add build change connect create delete edit find make manage new open remove see send set setup start stop turn update use view".split(" "));

export type QueryTerm = { term: string; weight: number };

/**
 * The question's own words (weight 1; action verbs 0.3), the app's names for them (0.7) and for two-word phrases (1),
 * without filler words.
 */
export function expandQuestion(question: string): QueryTerm[] {
  const words = (question.toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 60);
  const out = new Map<string, number>();
  const add = (term: string, weight: number) => out.set(term, Math.max(out.get(term) ?? 0, weight));
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const pair = i + 1 < words.length ? `${w} ${words[i + 1]}` : null;
    for (const s of pair ? (SYNONYMS[pair] ?? []) : []) add(s, 1);
    if (STOP.has(w) || w.length < 2) continue;
    add(w, LOW.has(w) ? 0.3 : 1);
    for (const s of SYNONYMS[w] ?? []) add(s, 0.7);
  }
  return [...out].slice(0, 40).map(([term, weight]) => ({ term, weight }));
}

export type RankedArticle = { slug: string; title: string; summary: string; audience: KbAudience; area: string; score: number };

/**
 * Published articles for the audiences, best first. Each term counts by its weight × (how rare it is in the articles
 * (log(1 + articles / articles with it)) × (how well it matches the article, title words weighing most, + 0.5 when
 * it's in a section heading) + how rare it is in titles when it's in this one's title).
 * Articles scoring under `minShare` of the best one are dropped.
 */
export async function rankKbArticles(
  tx: UserTx,
  question: string,
  opts: { audiences: KbAudience[]; limit?: number; minShare?: number },
): Promise<RankedArticle[]> {
  const terms = expandQuestion(question);
  if (!terms.length || !opts.audiences.length) return [];
  const limit = Math.max(1, Math.min(opts.limit ?? 5, 50));
  const termList = sql`array[${sql.join(terms.map((t) => sql`${t.term}`), sql`, `)}]::text[]`;
  const weightList = sql`array[${sql.join(terms.map((t) => sql`${t.weight}`), sql`, `)}]::float8[]`;
  const audienceList = sql`array[${sql.join(opts.audiences.map((a) => sql`${a}`), sql`, `)}]::text[]`;
  const rows = await tx.execute<{ slug: string; title: string; summary: string; audience: KbAudience; area: string; score: number }>(sql`
    with q0 as (select u.t, u.w, plainto_tsquery('english', u.t) as tq from unnest(${termList}, ${weightList}) as u(t, w)),
    q as (select * from q0 where numnode(q0.tq) > 0),
    a as (
      select k.slug, k.title, k.summary, k.audience::text as audience, k.area, k.position, k.search,
        to_tsvector('english', coalesce((select string_agg(h[1], ' ') from regexp_matches(k.body_md, '^#{1,4} +(.+)$', 'gn') as h), '')) as heads
      from public.kb_articles k
      where k.published and k.audience::text = any(${audienceList})
    ),
    n as (select greatest(count(*), 1)::float8 as total from a),
    m as (
      select a.slug, q.t, q.w, ts_rank('{0.1, 0.2, 0.4, 1.0}', a.search, q.tq) as r, to_tsvector('english', a.title) @@ q.tq as in_title, a.heads @@ q.tq as in_heading
      from a join q on a.search @@ q.tq
    ),
    df as (select m.t, count(*)::float8 as c, count(*) filter (where m.in_title)::float8 as ct from m group by m.t)
    select a.slug, a.title, a.summary, a.audience, a.area,
      sum(m.w * (ln(1 + n.total / df.c) * (m.r + case when m.in_heading then 0.5 else 0 end) + case when m.in_title then ln(1 + n.total / df.ct) else 0 end))::float8 as score
    from a
    join m on m.slug = a.slug
    join df on df.t = m.t
    cross join n
    group by a.slug, a.title, a.summary, a.audience, a.area, a.position
    order by score desc, a.position, a.title
    limit ${limit}
  `);
  const best = rows[0]?.score ?? 0;
  const minShare = opts.minShare ?? 0.2;
  return rows.filter((r) => r.score > 0 && r.score >= best * minShare).map((r) => ({ ...r, score: Number(r.score) }));
}

/**
 * An article cut to about `max` characters, keeping its opening and then the sections (by heading) that mention the
 * question's words most, in the article's own order. Short articles come back whole.
 */
export function relevantExcerpt(body: string, terms: QueryTerm[], max: number): string {
  if (body.length <= max) return body;
  const parts = body.split(/\n(?=#{1,4} )/);
  const roots = terms.map((t) => ({ root: t.term.toLowerCase().slice(0, Math.max(4, Math.min(t.term.length, 6))), weight: t.weight }));
  const scored = parts.map((text, i) => {
    const lower = text.toLowerCase();
    const heading = lower.split("\n", 1)[0] ?? "";
    let score = 0;
    for (const r of roots) {
      const hits = lower.split(r.root).length - 1;
      if (hits) score += r.weight * (Math.min(hits, 5) + (heading.includes(r.root) ? 5 : 0));
    }
    return { i, text, score: i === 0 ? Number.POSITIVE_INFINITY : score };
  });
  const keep = new Map<number, number>();
  let used = 0;
  for (const s of [...scored].sort((x, y) => y.score - x.score)) {
    if (s.score <= 0 || used >= max) break;
    const size = Math.min(s.text.length, max - used);
    if (size < Math.min(400, s.text.length)) continue;
    keep.set(s.i, size);
    used += size;
  }
  return scored
    .filter((s) => keep.has(s.i))
    .map((s) => {
      const size = keep.get(s.i)!;
      return size < s.text.length ? `${s.text.slice(0, size)}\n…` : s.text;
    })
    .join("\n\n…\n\n");
}
