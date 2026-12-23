import { domains, forms, funnelSteps, funnels, pageAbTests, pages, workflows, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { FUNNEL_PAGE_TYPE_KEYS, funnelMergeFields, funnelStepPageType, parseFunnelSettings, type FunnelPageType } from "./funnel-settings";
import { syncFunnelFormRedirects } from "./funnels";
import { blankSection, isHtmlPage, parsePageContent, type PageContent, type Section } from "./page-schema";
import { brandPageTheme } from "./brand-kit";
import { createPage, pageSlugSchema, publishPage, savePageTrackingCode, setPageSeo, withIds } from "./pages";
import { NOT_A_NEXT_STEP } from "./funnel-next-step";
import { slugify } from "./tenancy";
import { appOrigin } from "./trigger-links";

/**
 * Editing a funnel's steps (T1): rename, change a page's web address (the old one keeps working
 * with a 308, see page_slug_history), set a link step's address, reorder, add and remove. Every
 * change that can move "the next step" re-points the funnel's forms (syncFunnelFormRedirects).
 * Runs as the signed-in admin (RLS: funnel_steps and funnels are written by account admins).
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };

const ADMIN_ONLY = "Only admins can change funnels.";

function rethrow(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY);
  if (isUniqueViolation(error)) throw new UserFacingError("That web address is already used by another page in this account.");
  throw error;
}

export const funnelStepNameSchema = z.string().trim().min(1, "Name the step").max(80, "Keep the name under 80 characters");

/** The {{funnel.*}} fields a link step can use. */
export const FUNNEL_LINK_FIELDS = Object.keys(funnelMergeFields("x", parseFunnelSettings({})));

/** A link or checkout step's address: a full https:// link, or one {{funnel.*}} field holding one. */
export const funnelStepUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    const field = /^\{\{\s*funnel\.([a-z_]+)\s*\}\}$/.exec(v);
    if (field) return FUNNEL_LINK_FIELDS.includes(field[1]!);
    try {
      const u = new URL(v);
      return u.protocol === "https:" && !!u.hostname && !/\s/.test(v);
    } catch {
      return false;
    }
  }, "Use a full https:// link, or a funnel field such as {{funnel.offer_link}}");

async function loadSteps(tx: UserTx, subAccountId: string, funnelId: string) {
  const [f] = await tx.select({ id: funnels.id, name: funnels.name, type: funnels.type, status: funnels.status, assets: funnels.assets }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) throw new UserFacingError("That funnel no longer exists.");
  const steps = await tx
    .select({ id: funnelSteps.id, key: funnelSteps.key, name: funnelSteps.name, kind: funnelSteps.kind, position: funnelSteps.position, pageId: funnelSteps.pageId, url: funnelSteps.url, slug: pages.slug, publishedAt: pages.publishedAt })
    .from(funnelSteps)
    .leftJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(eq(funnelSteps.funnelId, funnelId))
    .orderBy(asc(funnelSteps.position), asc(funnelSteps.createdAt));
  return { funnel: f, steps };
}

function findStep<T extends { id: string }>(steps: T[], stepId: string) {
  const s = steps.find((x) => x.id === stepId);
  if (!s) throw new UserFacingError("That step is no longer in this funnel.");
  return s;
}

/** Writes positions 0..n in the given order (only rows that moved). */
async function writeOrder(tx: UserTx, ordered: { id: string; position: number }[]) {
  for (const [i, s] of ordered.entries()) if (s.position !== i) await tx.update(funnelSteps).set({ position: i }).where(eq(funnelSteps.id, s.id));
}

export async function renameFunnelStep(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, name: string) {
  const n = funnelStepNameSchema.parse(name);
  try {
    const { steps } = await loadSteps(tx, subAccountId, funnelId);
    findStep(steps, stepId);
    const rows = await tx.update(funnelSteps).set({ name: n }).where(and(eq(funnelSteps.funnelId, funnelId), eq(funnelSteps.id, stepId))).returning({ id: funnelSteps.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
  } catch (error) {
    rethrow(error);
  }
}

/** `/p/<sub>/<slug>` at the end of a link, or before its query or fragment. */
const pathPattern = (subAccountId: string, slug: string) => new RegExp(`/p/${subAccountId}/${slug}(?=$|[?#])`);

/**
 * Changes a page step's web address. The old address keeps working (308 to the new one); the
 * funnel's forms and link steps that pointed at it are rewritten.
 */
export async function setFunnelStepPath(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, slug: string) {
  const next = pageSlugSchema.parse(slug);
  try {
    const { funnel, steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    if (step.kind !== "page" || !step.pageId || !step.slug) throw new UserFacingError("Only page steps have a web address. Set this step's link instead.");
    const old = step.slug;
    if (old === next) return { slug: next, changed: false };
    const [taken] = await tx.select({ title: pages.title }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.slug, next)));
    if (taken) throw new UserFacingError(`/${next} is already used by the page "${taken.title}". Pick another address.`);
    const rows = await tx.update(pages).set({ slug: next }).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, step.pageId))).returning({ id: pages.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);

    // The funnel's forms (redirect and "not a fit" links) and link steps follow the new address.
    const from = pathPattern(subAccountId, old);
    const to = `/p/${subAccountId}/${next}`;
    const formIds = funnel.assets?.formIds ?? [];
    if (formIds.length) {
      const rowsF = await tx.select({ id: forms.id, settings: forms.settings }).from(forms).where(and(eq(forms.subAccountId, subAccountId), inArray(forms.id, formIds)));
      for (const r of rowsF) {
        const st = (r.settings ?? {}) as { redirectUrl?: string | null; disqualify?: { redirectUrl?: string | null } & Record<string, unknown> };
        const patch: Record<string, unknown> = {};
        if (st.redirectUrl && from.test(st.redirectUrl)) patch.redirectUrl = st.redirectUrl.replace(from, to);
        if (st.disqualify?.redirectUrl && from.test(st.disqualify.redirectUrl)) patch.disqualify = { ...st.disqualify, redirectUrl: st.disqualify.redirectUrl.replace(from, to) };
        if (Object.keys(patch).length) await tx.update(forms).set({ settings: sql`${forms.settings} || ${JSON.stringify(patch)}::jsonb` }).where(eq(forms.id, r.id));
      }
    }
    for (const s of steps) if (s.url && from.test(s.url)) await tx.update(funnelSteps).set({ url: s.url.replace(from, to) }).where(eq(funnelSteps.id, s.id));
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
    return { slug: next, changed: true, previous: old };
  } catch (error) {
    rethrow(error);
  }
}

/** Sets a link or checkout step's address (https:// or a {{funnel.*}} field). */
export async function setFunnelStepUrl(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, url: string) {
  const u = funnelStepUrlSchema.parse(url);
  try {
    const { steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    if (step.kind !== "link" && step.kind !== "checkout") throw new UserFacingError(step.kind === "page" ? "Page steps use a web address on this site. Change the address instead." : "This step's link comes from the funnel settings.");
    await tx.update(funnelSteps).set({ url: u }).where(eq(funnelSteps.id, step.id));
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
  } catch (error) {
    rethrow(error);
  }
}

/** Moves a step to a new place (0-based) and re-points the forms' "next step". */
export async function moveFunnelStep(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, toIndex: number) {
  const to = z.number().int().min(0).parse(toIndex);
  try {
    const { steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    const rest = steps.filter((s) => s.id !== step.id);
    rest.splice(Math.min(to, rest.length), 0, step);
    await writeOrder(tx, rest);
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
    return rest.map((s) => s.id);
  } catch (error) {
    rethrow(error);
  }
}

const stepKey = (type: FunnelPageType) => `${type}_${randomUUID().slice(0, 8)}`;

type NoId<T> = T extends unknown ? Omit<T, "id"> : never;
const hero = (heading: string, subheading: string, ctaLabel: string, ctaHref: string, eyebrow: string | null = null): NoId<Section> =>
  ({ type: "hero", eyebrow, heading, subheading, ctaLabel, ctaHref, secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" }) as NoId<Section>;
const bullets = (heading: string, items: string[]): NoId<Section> =>
  ({ type: "features", heading, subheading: null, items: items.map((t) => ({ icon: "check", title: t, description: "[One sentence.]" })) }) as NoId<Section>;
const cta = (heading: string, ctaLabel: string, ctaHref: string): NoId<Section> => ({ type: "cta", heading, subheading: null, ctaLabel, ctaHref }) as NoId<Section>;
const text = (heading: string | null, body: string): NoId<Section> => ({ type: "text", heading, body }) as NoId<Section>;

/** A starter layout for each page type: real sections with [placeholders] to replace. Forms and calendars are picked in the editor. */
export function funnelPageStarter(type: FunnelPageType, name: string): NoId<Section>[] {
  switch (type) {
    case "optin":
      return [hero("[The result your free offer gives]", "[Who it's for, in one sentence.]", "Get it free", "#form", "Free [guide / video / checklist]"), bullets("What you'll get", ["[Point 1]", "[Point 2]", "[Point 3]"]), { type: "form", heading: "Get instant access", subheading: null, formId: null } as NoId<Section>];
    case "sales":
      return [
        hero("[The big promise of your offer]", "[Who it's for and the result they get.]", "Get started", "#pricing"),
        bullets("What's inside", ["[Benefit 1]", "[Benefit 2]", "[Benefit 3]"]),
        { ...blankSection("testimonials") } as NoId<Section>,
        { ...blankSection("pricing") } as NoId<Section>,
        { ...blankSection("faq") } as NoId<Section>,
        cta("[Ready to start?]", "Get started", "{{funnel.offer_link}}"),
      ];
    case "order":
      return [hero(`[${name}]`, "[What they get, in one line.] Only {{funnel.price}}.", "Pay now", "{{funnel.offer_link}}", "Complete your order"), bullets("Your order includes", ["[Item 1]", "[Item 2]", "[Bonus]"]), text(null, "[Guarantee or refund promise. Secure payment.]")];
    case "upsell":
      return [hero("Wait! [One-time offer]", "[Why this makes their purchase even better.] Only {{funnel.upsell_price}}, today only.", "Yes, add it", "{{funnel.upsell_link}}", "Your order is almost complete"), bullets("You'll also get", ["[Benefit 1]", "[Benefit 2]"]), text(null, "[No thanks, I'll skip this offer: link to the next step]")];
    case "thank_you":
      return [hero("Thank you!", "[Confirm what happened and what they get.]", "[Next step]", "{{funnel.offer_link}}", "You're in"), text("What happens next", "[1. Check your email. 2. … 3. …]")];
    case "booking":
      return [hero("[Book your free call]", "[What the call covers and how long it takes.]", "Pick a time", "#booking"), { type: "booking", heading: "Pick a time that suits you", subheading: null, calendarId: null } as NoId<Section>];
    case "webinar_registration":
      return [
        hero("[Free live training: the result]", "{{funnel.event_start}}", "Save my seat", "#form", "Free webinar"),
        { ...blankSection("countdown") } as NoId<Section>,
        bullets("On the training you'll learn", ["[Secret 1]", "[Secret 2]", "[Secret 3]"]),
        { type: "form", heading: "Save your seat", subheading: null, formId: null } as NoId<Section>,
      ];
    case "watch":
      return [{ ...blankSection("video") } as NoId<Section>, cta("[What to do after watching]", "[Next step]", "{{funnel.offer_link}}")];
    case "custom":
      return [hero(name, "[Say what this page is for.]", "Continue", "#"), { ...blankSection("text") } as NoId<Section>];
  }
}

export const addFunnelStepInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("page"),
    name: funnelStepNameSchema,
    /** What the page is for (default: custom). */
    pageType: z.enum(FUNNEL_PAGE_TYPE_KEYS).default("custom"),
    /** "blank": a heading only; "layout": the page type's starter layout; "copy": a copy of `copyPageId` (one of the account's pages, its draft). */
    start: z.enum(["blank", "layout", "copy"]).default("blank"),
    copyPageId: z.string().uuid().nullish(),
    afterStepId: z.string().uuid().nullish(),
  }),
  z.object({ kind: z.literal("link"), name: funnelStepNameSchema, url: funnelStepUrlSchema, afterStepId: z.string().uuid().nullish() }),
  /** An existing page of the account (built or HTML website page); the step name defaults to the page's title. */
  z.object({ kind: z.literal("existing_page"), pageId: z.string().uuid(), name: funnelStepNameSchema.optional(), pageType: z.enum(FUNNEL_PAGE_TYPE_KEYS).default("custom"), afterStepId: z.string().uuid().nullish() }),
]);

/** A free web address for a new step page, based on the funnel's (the first page step's address, else its name). */
async function newStepSlug(tx: UserTx, subAccountId: string, funnelName: string, steps: { kind: string; slug: string | null }[], name: string) {
  const first = steps.find((s) => s.kind === "page" && s.slug)?.slug;
  const base = (first ?? slugify(funnelName)).slice(0, 40).replace(/-+$/, "") || "funnel";
  const part = slugify(name).slice(0, 20).replace(/-+$/, "") || "page";
  const used = new Set((await tx.select({ slug: pages.slug }).from(pages).where(eq(pages.subAccountId, subAccountId))).map((r) => r.slug));
  // The first page of a funnel started from scratch gets the funnel's own address.
  if (!first && !used.has(base)) return base;
  let slug = `${base}-${part}`;
  for (let i = 2; used.has(slug); i++) slug = `${base}-${part}-${i}`;
  return slug;
}

const DEFAULT_THEME: PageContent["theme"] = { primaryColor: "#4f46e5", style: "light", font: "sans" };

/** A page's draft content for a copy: the same sections (new ids), theme, popup and HTML, and its own SEO title. */
function copiedContent(content: unknown, title: string): PageContent {
  const c = (content ?? {}) as PageContent;
  const sections = Array.isArray(c.sections) ? (c.sections as (Section & { id?: string })[]).map(({ id: _id, ...rest }) => rest as Section) : [];
  return { ...c, theme: c.theme ?? DEFAULT_THEME, seo: { ...(c.seo ?? { description: "" }), title }, sections: withIds(sections) } as PageContent;
}

/**
 * The look a new step's page starts with (docs/FUNNELS.md "Funnel look"): the funnel's own look, from its first
 * section page (colour, light / dark, fonts and theme tokens), else the account's brand, so an added step matches.
 */
async function funnelStartTheme(tx: UserTx, subAccountId: string, steps: { pageId: string | null }[]): Promise<PageContent["theme"]> {
  const ids = steps.map((s) => s.pageId).filter((id): id is string => !!id);
  if (ids.length) {
    const rows = await tx.select({ id: pages.id, content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, parsePageContent(r.content)]));
    for (const id of ids) {
      const c = byId.get(id);
      if (c && !isHtmlPage(c) && c.theme) return c.theme;
    }
  }
  return brandPageTheme(tx, subAccountId);
}

/**
 * Adds a step: a new draft page (its own web address, based on the funnel's) of a page type, starting blank, from the
 * type's starter layout or as a copy of one of the account's pages; an existing page of the account (it keeps its
 * address; a page can be a step of one funnel only); or an outside link. After the given step (default: at the end).
 * In a live funnel a draft page stays a draft and the forms skip it until it's published.
 */
export async function addFunnelStep(tx: UserTx, scope: Scope, funnelId: string, input: z.input<typeof addFunnelStepInput>) {
  const d = addFunnelStepInput.parse(input);
  try {
    const { funnel, steps } = await loadSteps(tx, scope.subAccountId, funnelId);
    const at = d.afterStepId ? steps.findIndex((s) => s.id === d.afterStepId) + 1 : steps.length;
    if (d.afterStepId && at === 0) throw new UserFacingError("That step is no longer in this funnel.");
    let pageId: string | null = null;
    let name = d.name ?? "";
    if (d.kind === "existing_page") {
      const [page] = await tx.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, d.pageId)));
      if (!page) throw new UserFacingError("That page no longer exists in this account.");
      const [used] = await tx
        .select({ funnel: funnels.name })
        .from(funnelSteps)
        .innerJoin(funnels, eq(funnels.id, funnelSteps.funnelId))
        .where(and(eq(funnelSteps.subAccountId, scope.subAccountId), eq(funnelSteps.pageId, page.id)))
        .limit(1);
      if (used) throw new UserFacingError(`That page is already a step of the funnel "${used.funnel}".`);
      pageId = page.id;
      name = d.name ?? funnelStepNameSchema.parse(page.title.slice(0, 80));
    }
    if (d.kind === "page") {
      const slug = await newStepSlug(tx, scope.subAccountId, funnel.name, steps, d.name);
      let content: PageContent;
      if (d.start === "copy") {
        if (!d.copyPageId) throw new UserFacingError("Pick the page to copy.");
        const [src] = await tx.select({ content: pages.content }).from(pages).where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, d.copyPageId)));
        if (!src) throw new UserFacingError("That page no longer exists in this account.");
        content = copiedContent(src.content, d.name);
      } else {
        const sections =
          d.start === "layout"
            ? funnelPageStarter(d.pageType, d.name)
            : [hero(d.name, "[Say what this page is for.]", "Continue", "#")];
        content = { theme: await funnelStartTheme(tx, scope.subAccountId, steps), seo: { title: d.name, description: "" }, sections: withIds(sections) };
      }
      const created = await createPage(tx, scope, { title: `${funnel.name}: ${d.name}`.slice(0, 120), slug, content });
      pageId = created.id;
    }
    const key = d.kind === "link" ? `link_${randomUUID().slice(0, 8)}` : stepKey(d.pageType);
    const [row] = await tx
      .insert(funnelSteps)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, funnelId, position: at, key, name, kind: d.kind === "link" ? "link" : "page", pageId, url: d.kind === "link" ? d.url : null })
      .returning({ id: funnelSteps.id, position: funnelSteps.position });
    const ordered: { id: string; position: number }[] = [...steps];
    ordered.splice(at, 0, row!);
    await writeOrder(tx, ordered);
    await syncFunnelFormRedirects(tx, scope.subAccountId, funnelId);
    return { id: row!.id, pageId };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Duplicates a step right after it: a page step gets a copy of its page (a new draft with its own web address, same
 * sections and form / calendar choices), a link or checkout step the same link. The copy is named "<name> (copy)".
 * With `toFunnelId` (GHL's Clone to another funnel), the copy goes to the end of that funnel instead, keeping the
 * step's name, with an address based on that funnel's name; both funnels' forms are re-pointed.
 * Webinar, form and calendar steps belong to what the template made and aren't copied.
 */
export async function duplicateFunnelStep(tx: UserTx, scope: Scope, funnelId: string, stepId: string, opts: { toFunnelId?: string } = {}) {
  try {
    const { funnel, steps } = await loadSteps(tx, scope.subAccountId, funnelId);
    const step = findStep(steps, stepId);
    const elsewhere = opts.toFunnelId && opts.toFunnelId !== funnelId ? await loadSteps(tx, scope.subAccountId, opts.toFunnelId) : null;
    const target = elsewhere ?? { funnel, steps };
    const targetId = elsewhere ? opts.toFunnelId! : funnelId;
    const at = elsewhere ? target.steps.length : steps.indexOf(step) + 1;
    const name = funnelStepNameSchema.parse(elsewhere ? step.name : `${step.name.slice(0, 73)} (copy)`);
    let pageId: string | null = null;
    if (step.kind === "page") {
      if (!step.pageId) throw new UserFacingError("This step has no page to copy.");
      const [src] = await tx.select({ content: pages.content }).from(pages).where(eq(pages.id, step.pageId));
      if (!src) throw new UserFacingError("That page no longer exists in this account.");
      const slug = await newStepSlug(tx, scope.subAccountId, target.funnel.name, target.steps, name);
      const created = await createPage(tx, scope, { title: `${target.funnel.name}: ${name}`.slice(0, 120), slug, content: copiedContent(src.content, name) });
      pageId = created.id;
    } else if (step.kind !== "link" && step.kind !== "checkout") {
      throw new UserFacingError("Only page, link and checkout steps can be duplicated.");
    }
    const key = step.kind === "page" ? stepKey(funnelStepPageType(step.key)) : `${step.kind}_${randomUUID().slice(0, 8)}`;
    const [row] = await tx
      .insert(funnelSteps)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, funnelId: targetId, position: at, key, name, kind: step.kind, pageId, url: step.kind === "page" ? null : step.url })
      .returning({ id: funnelSteps.id, position: funnelSteps.position });
    if (!row) throw new UserFacingError(ADMIN_ONLY);
    const ordered: { id: string; position: number }[] = [...target.steps];
    ordered.splice(at, 0, row);
    await writeOrder(tx, ordered);
    await syncFunnelFormRedirects(tx, scope.subAccountId, targetId);
    return { id: row.id, pageId, funnelId: targetId, funnelName: target.funnel.name };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * After a page is published or taken offline outside the funnel editor (e.g. publish_page over MCP):
 * re-points the forms of the funnel it's a step of, so they send people to it (or skip it). Returns the funnel ids.
 */
export async function syncPageFunnels(tx: UserTx, subAccountId: string, pageId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ funnelId: funnelSteps.funnelId })
    .from(funnelSteps)
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.pageId, pageId)));
  for (const r of rows) await syncFunnelFormRedirects(tx, subAccountId, r.funnelId);
  return rows.map((r) => r.funnelId);
}

/**
 * After a custom page's forms were synced: its funnels' forms are re-pointed to the next step (as syncPageFunnels),
 * in a savepoint, so a role that can't change forms still saves the page.
 */
export async function syncPageFunnelsQuietly(tx: UserTx, subAccountId: string, pageId: string): Promise<void> {
  await tx.transaction((sp) => syncPageFunnels(sp, subAccountId, pageId)).catch((error) => {
    if (!isPermissionDenied(error)) throw error;
  });
}

/** Publishes a page step's page (e.g. one added to a live funnel) and lets the forms send people to it. */
export async function publishFunnelStepPage(tx: UserTx, subAccountId: string, funnelId: string, stepId: string) {
  try {
    const { steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    if (!step.pageId) throw new UserFacingError("This step has no page to publish.");
    await publishPage(tx, subAccountId, step.pageId);
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
  } catch (error) {
    rethrow(error);
  }
}

export type FunnelStepReference = { kind: "form" | "funnel_form" | "automation"; id: string; name: string };

/**
 * What still points at a step's page: forms that send people there (other than the funnel's own
 * "next step", which is re-pointed), the funnel forms the page shows, and automations whose
 * messages link to it. Removing the step keeps the page, so these keep working, but the funnel's
 * flow changes.
 */
export async function funnelStepReferences(tx: UserTx, subAccountId: string, funnelId: string, stepId: string): Promise<FunnelStepReference[]> {
  const { funnel, steps } = await loadSteps(tx, subAccountId, funnelId);
  const step = findStep(steps, stepId);
  if (!step.pageId || !step.slug) return [];
  const path = `/p/${subAccountId}/${step.slug}`;
  const like = `%${path}%`;
  const out: FunnelStepReference[] = [];
  const funnelForms = new Set(funnel.assets?.formIds ?? []);
  const formRows = await tx
    .select({ id: forms.id, name: forms.name, settings: forms.settings })
    .from(forms)
    .where(and(eq(forms.subAccountId, subAccountId), sql`${forms.settings}::text like ${like}`));
  const re = pathPattern(subAccountId, step.slug);
  for (const r of formRows) {
    const st = (r.settings ?? {}) as { redirectUrl?: string | null; disqualify?: { redirectUrl?: string | null } };
    const viaDisqualify = !!st.disqualify?.redirectUrl && re.test(st.disqualify.redirectUrl);
    const viaRedirect = !!st.redirectUrl && re.test(st.redirectUrl);
    if (viaDisqualify || (viaRedirect && !funnelForms.has(r.id))) out.push({ kind: "form", id: r.id, name: r.name });
  }
  const [page] = await tx.select({ content: pages.content }).from(pages).where(eq(pages.id, step.pageId));
  const shown = JSON.stringify(page?.content ?? {});
  if (funnelForms.size) {
    const ff = await tx.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, [...funnelForms]));
    for (const r of ff) if (shown.includes(`"formId":"${r.id}"`)) out.push({ kind: "funnel_form", id: r.id, name: r.name });
  }
  const wf = await tx.select({ id: workflows.id, name: workflows.name }).from(workflows).where(and(eq(workflows.subAccountId, subAccountId), sql`${workflows.steps}::text like ${like}`)).catch(() => []);
  for (const r of wf) out.push({ kind: "automation", id: r.id, name: r.name });
  return out;
}

/** The pop-up and embedded forms a page shows: section pages' pop-up and form sections, HTML pages' data-asr-* attributes. */
export function pageFormIds(content: unknown): string[] {
  const ids = new Set<string>();
  const json = JSON.stringify(content ?? {});
  for (const m of json.matchAll(/"formId":"([0-9a-f-]{36})"/gi)) ids.add(m[1]!.toLowerCase());
  const html = (content as { html?: unknown } | null)?.html;
  if (typeof html === "string") {
    for (const m of html.matchAll(/data-asr-(?:popup|form|embed)\s*=\s*["']([0-9a-f-]{36})["']|#popup:([0-9a-f-]{36})/gi)) ids.add((m[1] ?? m[2])!.toLowerCase());
  }
  return [...ids];
}

/**
 * Puts another page of the account on a page step (docs/FUNNELS.md "Use your own page for a step"), e.g. a custom HTML
 * landing page in place of the template's section page. The step keeps its place, name and role (a Paid VSL's landing
 * step stays the landing step). Domains whose home page was the old page open the new one. With `keepAddress` (the
 * default) the new page also takes over the step's web address, and the old page moves to "<address>-old" (it's kept
 * under Pages); otherwise the new page keeps its own address. The funnel's forms are re-pointed. Returns the funnel forms the old page showed and
 * whether the new page shows them, so a pop-up form can be wired (data-asr-popup="<form id>") on an HTML page.
 */
export async function replaceFunnelStepPage(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, pageId: string, opts: { keepAddress?: boolean } = {}) {
  const keepAddress = opts.keepAddress ?? true;
  try {
    const { funnel, steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    if (step.kind !== "page" || !step.pageId) throw new UserFacingError("Only page steps can show another page.");
    if (step.pageId === pageId) throw new UserFacingError("That page is already this step's page.");
    const [page] = await tx.select({ id: pages.id, slug: pages.slug, content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
    if (!page) throw new UserFacingError("That page no longer exists in this account.");
    const [used] = await tx
      .select({ funnel: funnels.name })
      .from(funnelSteps)
      .innerJoin(funnels, eq(funnels.id, funnelSteps.funnelId))
      .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.pageId, page.id)))
      .limit(1);
    if (used) throw new UserFacingError(`That page is already a step of the funnel "${used.funnel}".`);
    const [old] = await tx.select({ id: pages.id, slug: pages.slug, content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, step.pageId)));
    let slug = page.slug;
    let previousSlug = old?.slug ?? null;
    if (keepAddress && old) {
      // Free the step's address first (addresses are unique in an account), then give it to the new page.
      const taken = new Set((await tx.select({ slug: pages.slug }).from(pages).where(eq(pages.subAccountId, subAccountId))).map((r) => r.slug));
      const base = `${old.slug.slice(0, 56).replace(/-+$/, "")}-old`;
      let moved = base;
      for (let i = 2; taken.has(moved); i++) moved = `${base}-${i}`;
      const a = await tx.update(pages).set({ slug: moved }).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, old.id))).returning({ id: pages.id });
      if (a.length === 0) throw new UserFacingError(ADMIN_ONLY);
      await tx.update(pages).set({ slug: old.slug }).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, page.id)));
      slug = old.slug;
      previousSlug = moved;
    }
    const rows = await tx.update(funnelSteps).set({ pageId: page.id }).where(and(eq(funnelSteps.funnelId, funnelId), eq(funnelSteps.id, step.id))).returning({ id: funnelSteps.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    // Domains that opened the old page at / open the new one, whichever address it keeps.
    if (old) await tx.update(domains).set({ homePageId: page.id }).where(and(eq(domains.subAccountId, subAccountId), eq(domains.homePageId, old.id)));
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
    const funnelForms = new Set((funnel.assets?.formIds ?? []).map((f) => f.toLowerCase()));
    const oldForms = pageFormIds(old?.content).filter((f) => funnelForms.has(f));
    const shown = new Set(pageFormIds(page.content));
    return { stepId: step.id, pageId: page.id, slug, previousPageId: old?.id ?? null, previousSlug, forms: oldForms.map((formId) => ({ formId, shownOnNewPage: shown.has(formId) })) };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Takes a step out of the funnel. A page step's page is kept (under Pages, still live if it was),
 * so links to it keep working. Refuses the funnel's only step, and anything still pointing at the
 * page unless `force` (the user saw the list from funnelStepReferences).
 */
export async function removeFunnelStep(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, opts: { force?: boolean } = {}) {
  try {
    const { funnel, steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    // Template funnels keep at least one step; a funnel started from scratch can be emptied and built again.
    if (steps.length <= 1 && funnel.type !== "blank") throw new UserFacingError("A funnel needs at least one step.");
    const refs = await funnelStepReferences(tx, subAccountId, funnelId, stepId);
    if (refs.length && !opts.force) {
      throw new UserFacingError(`Still in use: ${refs.map((r) => `${r.kind === "automation" ? "automation" : "form"} "${r.name}"`).join(", ")}. Confirm to remove the step anyway (the page itself stays).`);
    }
    const rows = await tx.delete(funnelSteps).where(and(eq(funnelSteps.funnelId, funnelId), eq(funnelSteps.id, step.id))).returning({ id: funnelSteps.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    await writeOrder(tx, steps.filter((s) => s.id !== step.id));
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
    return { removed: step.id, pageKept: step.pageId };
  } catch (error) {
    rethrow(error);
  }
}

/** The public address of a page step, for previews and copying. */
export function funnelStepPublicUrl(subAccountId: string, slug: string, origin = appOrigin()) {
  return `${origin ?? ""}/p/${subAccountId}/${slug}`;
}


// ── The funnel page's step panel (docs/FUNNELS.md "Steps tab") ─────────────────────────────

export type FunnelStepDetail = {
  stepId: string;
  pageId: string | null;
  /** The page's own title (Pages list), not the step name. */
  pageTitle: string | null;
  html: boolean;
  seo: { title: string; description: string; image: string; noindex: boolean };
  headCode: string;
  bodyCode: string;
  /** The draft has changes that aren't live yet (published pages only). */
  changed: boolean;
  updatedAt: Date | null;
  /** The forms the page shows and where they send people after a submit. */
  forms: { id: string; name: string; redirectUrl: string | null }[];
  /** The step visitors go to after this one (the forms' "next step"). */
  next: { stepId: string; name: string } | null;
  /** The page's running split test, else its latest one. */
  ab: { id: string; status: "running" | "ended"; goal: string; splitPercent: number; variantPageId: string; variantTitle: string; winner: string | null } | null;
};

/**
 * What the step panel shows for each step, in one go: the page's search and share details, its own head / body code,
 * unpublished changes, the forms it shows (with where they send people), the next step and its split test.
 */
export async function funnelStepDetails(tx: UserTx, subAccountId: string, funnelId: string): Promise<FunnelStepDetail[]> {
  const { funnel, steps } = await loadSteps(tx, subAccountId, funnelId);
  const pageIds = steps.map((s) => s.pageId).filter((x): x is string => !!x);
  const pageRows = pageIds.length
    ? await tx
        .select({
          id: pages.id,
          title: pages.title,
          seo: sql<Record<string, unknown> | null>`${pages.content} -> 'seo'`,
          headCode: sql<string | null>`${pages.content} ->> 'headCode'`,
          bodyCode: sql<string | null>`${pages.content} ->> 'bodyCode'`,
          html: sql<boolean>`jsonb_typeof(${pages.content} -> 'html') = 'string'`,
          changed: sql<boolean>`${pages.publishedContent} is not null and ${pages.content} is distinct from ${pages.publishedContent}`,
          content: pages.content,
          updatedAt: pages.updatedAt,
        })
        .from(pages)
        .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, pageIds)))
    : [];
  const byPage = new Map(pageRows.map(({ content, ...r }) => [r.id, { ...r, formIds: pageFormIds(content) }]));
  const allForms = [...new Set([...byPage.values()].flatMap((r) => r.formIds))];
  const formRows = allForms.length
    ? await tx
        .select({ id: forms.id, name: forms.name, redirectUrl: sql<string | null>`${forms.settings} ->> 'redirectUrl'` })
        .from(forms)
        .where(and(eq(forms.subAccountId, subAccountId), inArray(forms.id, allForms)))
    : [];
  const formById = new Map(formRows.map((f) => [f.id, f]));
  const tests = pageIds.length
    ? await tx
        .select({
          id: pageAbTests.id,
          pageId: pageAbTests.pageId,
          status: pageAbTests.status,
          goal: pageAbTests.goal,
          splitPercent: pageAbTests.splitPercent,
          variantPageId: pageAbTests.variantPageId,
          variantTitle: sql<string>`(select title from public.pages v where v.id = ${pageAbTests.variantPageId})`,
          winner: pageAbTests.winner,
        })
        .from(pageAbTests)
        .where(and(eq(pageAbTests.subAccountId, subAccountId), inArray(pageAbTests.pageId, pageIds)))
        .orderBy(sql`${pageAbTests.status} = 'running' desc`, sql`${pageAbTests.startedAt} desc`)
    : [];
  const live = funnel.status === "published";
  return steps.map((s, i) => {
    const p = s.pageId ? byPage.get(s.pageId) : undefined;
    const seo = (p?.seo ?? {}) as { title?: unknown; description?: unknown; image?: unknown; noindex?: unknown };
    const next = steps.slice(i + 1).find((n) => !NOT_A_NEXT_STEP.has(n.key) && (n.kind === "page" ? !!n.slug && (!live || !!n.publishedAt) : (n.kind === "link" || n.kind === "checkout") && !!n.url));
    const t = s.pageId ? tests.find((x) => x.pageId === s.pageId) : undefined;
    return {
      stepId: s.id,
      pageId: s.pageId,
      pageTitle: p?.title ?? null,
      html: !!p?.html,
      seo: {
        title: typeof seo.title === "string" ? seo.title : "",
        description: typeof seo.description === "string" ? seo.description : "",
        image: typeof seo.image === "string" ? seo.image : "",
        noindex: seo.noindex === true,
      },
      headCode: p?.headCode ?? "",
      bodyCode: p?.bodyCode ?? "",
      changed: !!p?.changed,
      updatedAt: p?.updatedAt ?? null,
      forms: (p?.formIds ?? []).flatMap((id) => {
        const f = formById.get(id);
        return f ? [{ id: f.id, name: f.name, redirectUrl: f.redirectUrl }] : [];
      }),
      next: next ? { stepId: next.id, name: next.name } : null,
      ab: t ? { id: t.id, status: t.status as "running" | "ended", goal: t.goal, splitPercent: t.splitPercent, variantPageId: t.variantPageId, variantTitle: t.variantTitle, winner: t.winner } : null,
    };
  });
}

export const funnelStepSettingsInput = z.object({
  name: z.string().optional(),
  slug: z.string().optional(),
  seoTitle: z.string().max(200).optional(),
  seoDescription: z.string().max(500).optional(),
  seoImage: z.string().max(2000).nullable().optional(),
  noindex: z.boolean().optional(),
  headCode: z.string().optional(),
  bodyCode: z.string().optional(),
});

/**
 * The step's quick settings in one save (the settings drawer, update_funnel_step_settings): name, web address (the old
 * one redirects with a 308 and the funnel's forms follow), search and share details, and the page's own head / body code
 * (needs the custom code permission; unchanged code is left alone). Search, share and code go live when the page is
 * published. Returns what changed.
 */
export async function saveFunnelStepSettings(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, raw: z.input<typeof funnelStepSettingsInput>) {
  const input = funnelStepSettingsInput.parse(raw);
  const { steps } = await loadSteps(tx, subAccountId, funnelId);
  const step = findStep(steps, stepId);
  const changed: string[] = [];
  if (input.name !== undefined && input.name.trim() !== step.name) {
    await renameFunnelStep(tx, subAccountId, funnelId, stepId, input.name);
    changed.push("name");
  }
  let previousSlug: string | null = null;
  if (input.slug !== undefined && step.kind === "page" && input.slug.trim() !== step.slug) {
    const r = await setFunnelStepPath(tx, subAccountId, funnelId, stepId, input.slug.trim());
    if (r?.changed) {
      previousSlug = r.previous ?? null;
      changed.push("address");
    }
  }
  if (pageSettingsTouched(input)) {
    if (!step.pageId) throw new UserFacingError("This step isn't a page: it has no search details or page code.");
    changed.push(...(await savePageSeoAndCode(tx, subAccountId, step.pageId, input)));
  }
  return { changed, previousSlug };
}

/**
 * Moves a step to another funnel of the account (the step's overflow menu, move_funnel_step_to_funnel): it leaves this
 * funnel and goes to the end of the other one (or `position`, 0-based), with its page, address and stats. Both funnels'
 * forms are re-pointed. A page step's funnel forms stay listed with the funnel they came from. Template funnels keep at
 * least one step.
 */
export async function moveFunnelStepToFunnel(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, toFunnelId: string, opts: { position?: number } = {}) {
  if (funnelId === toFunnelId) throw new UserFacingError("Pick another funnel: the step is already in this one.");
  try {
    const { funnel, steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    if (step.kind !== "page" && step.kind !== "link" && step.kind !== "checkout") throw new UserFacingError("Only page, link and checkout steps can move to another funnel.");
    if (steps.length <= 1 && funnel.type !== "blank") throw new UserFacingError("A funnel needs at least one step. Add another step before moving this one.");
    const target = await loadSteps(tx, subAccountId, toFunnelId);
    const at = Math.max(0, Math.min(opts.position ?? target.steps.length, target.steps.length));
    // Keys are unique per funnel and the template's own keys mean something there, so the step gets a fresh one.
    const key = step.kind === "page" ? stepKey(funnelStepPageType(step.key)) : `${step.kind}_${randomUUID().slice(0, 8)}`;
    const rows = await tx
      .update(funnelSteps)
      .set({ funnelId: toFunnelId, key, position: at })
      .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.funnelId, funnelId), eq(funnelSteps.id, step.id)))
      .returning({ id: funnelSteps.id, position: funnelSteps.position });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    await writeOrder(tx, steps.filter((s) => s.id !== step.id));
    const ordered: { id: string; position: number }[] = [...target.steps];
    ordered.splice(at, 0, { id: step.id, position: -1 });
    await writeOrder(tx, ordered);
    await syncFunnelFormRedirects(tx, subAccountId, funnelId);
    await syncFunnelFormRedirects(tx, subAccountId, toFunnelId);
    return { stepId: step.id, funnelId: toFunnelId, funnelName: target.funnel.name, position: at };
  } catch (error) {
    rethrow(error);
  }
}

/** Whether a quick-settings save touches the page's search details or code. */
export function pageSettingsTouched(input: { seoTitle?: unknown; seoDescription?: unknown; seoImage?: unknown; noindex?: unknown; headCode?: unknown; bodyCode?: unknown }) {
  return [input.seoTitle, input.seoDescription, input.seoImage, input.noindex, input.headCode, input.bodyCode].some((v) => v !== undefined);
}

/**
 * Saves a page's search and share details and its own head / body code from a quick-settings drawer, leaving unchanged
 * values alone (so someone without the custom code permission can still save the rest). Returns what changed: "seo", "code".
 */
export async function savePageSeoAndCode(
  tx: UserTx,
  subAccountId: string,
  pageId: string,
  input: { seoTitle?: string; seoDescription?: string; seoImage?: string | null; noindex?: boolean; headCode?: string; bodyCode?: string },
): Promise<string[]> {
  const changed: string[] = [];
  const [p] = await tx
    .select({ seo: sql<Record<string, unknown> | null>`${pages.content} -> 'seo'`, headCode: sql<string | null>`${pages.content} ->> 'headCode'`, bodyCode: sql<string | null>`${pages.content} ->> 'bodyCode'` })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  if (!p) throw new UserFacingError("That page no longer exists.");
  const seo = (p.seo ?? {}) as { title?: string; description?: string; image?: string; noindex?: boolean };
  const seoPatch: { title?: string; description?: string; image?: string | null; noindex?: boolean } = {};
  if (input.seoTitle !== undefined && input.seoTitle.trim() !== (seo.title ?? "")) seoPatch.title = input.seoTitle;
  if (input.seoDescription !== undefined && input.seoDescription.trim() !== (seo.description ?? "")) seoPatch.description = input.seoDescription;
  if (input.seoImage !== undefined && (input.seoImage ?? "").trim() !== (seo.image ?? "")) seoPatch.image = input.seoImage;
  if (input.noindex !== undefined && input.noindex !== (seo.noindex === true)) seoPatch.noindex = input.noindex;
  if (Object.keys(seoPatch).length) {
    await setPageSeo(tx, subAccountId, pageId, seoPatch);
    changed.push("seo");
  }
  const head = input.headCode ?? p.headCode ?? "";
  const body = input.bodyCode ?? p.bodyCode ?? "";
  if (head !== (p.headCode ?? "") || body !== (p.bodyCode ?? "")) {
    await savePageTrackingCode(tx, subAccountId, pageId, { headCode: head, bodyCode: body });
    changed.push("code");
  }
  return changed;
}
