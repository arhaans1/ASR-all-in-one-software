import { forms, funnelSteps, funnels, pages, workflows, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { funnelMergeFields, parseFunnelSettings } from "./funnel-settings";
import { syncFunnelFormRedirects } from "./funnels";
import { blankSection } from "./page-schema";
import { createPage, pageSlugSchema, publishPage, withIds } from "./pages";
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
  const [f] = await tx.select({ id: funnels.id, name: funnels.name, status: funnels.status, assets: funnels.assets }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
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

export const addFunnelStepInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page"), name: funnelStepNameSchema, afterStepId: z.string().uuid().nullish() }),
  z.object({ kind: z.literal("link"), name: funnelStepNameSchema, url: funnelStepUrlSchema, afterStepId: z.string().uuid().nullish() }),
  /** An existing page of the account (built or HTML website page); the step name defaults to the page's title. */
  z.object({ kind: z.literal("existing_page"), pageId: z.string().uuid(), name: funnelStepNameSchema.optional(), afterStepId: z.string().uuid().nullish() }),
]);

/**
 * Adds a step: a blank draft page (its own web address, based on the funnel's), an existing page of
 * the account (it keeps its address; a page can be a step of one funnel only) or an outside link,
 * after the given step (default: at the end). In a live funnel a draft page stays a draft and the
 * forms skip it until it's published.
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
      const base = (steps.find((s) => s.kind === "page" && s.slug)?.slug ?? slugify(funnel.name)).slice(0, 40).replace(/-+$/, "") || "funnel";
      const part = slugify(d.name).slice(0, 20).replace(/-+$/, "") || "page";
      const used = new Set((await tx.select({ slug: pages.slug }).from(pages).where(eq(pages.subAccountId, scope.subAccountId))).map((r) => r.slug));
      let slug = `${base}-${part}`;
      for (let i = 2; used.has(slug); i++) slug = `${base}-${part}-${i}`;
      const hero = blankSection("hero");
      const sections = withIds([hero.type === "hero" ? { ...hero, heading: d.name, subheading: "[Say what this page is for.]", ctaLabel: "Continue", ctaHref: "#" } : hero, blankSection("text")]);
      const created = await createPage(tx, scope, {
        title: `${funnel.name}: ${d.name}`.slice(0, 120),
        slug,
        content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: d.name, description: "" }, sections },
      });
      pageId = created.id;
    }
    const [row] = await tx
      .insert(funnelSteps)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, funnelId, position: at, key: `custom_${randomUUID().slice(0, 8)}`, name, kind: d.kind === "link" ? "link" : "page", pageId, url: d.kind === "link" ? d.url : null })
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

/**
 * Takes a step out of the funnel. A page step's page is kept (under Pages, still live if it was),
 * so links to it keep working. Refuses the funnel's only step, and anything still pointing at the
 * page unless `force` (the user saw the list from funnelStepReferences).
 */
export async function removeFunnelStep(tx: UserTx, subAccountId: string, funnelId: string, stepId: string, opts: { force?: boolean } = {}) {
  try {
    const { steps } = await loadSteps(tx, subAccountId, funnelId);
    const step = findStep(steps, stepId);
    if (steps.length <= 1) throw new UserFacingError("A funnel needs at least one step.");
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
