import { customValues, domains, forms, subAccounts, funnelSteps, funnels, pages, pipelineStages, pipelines, products, webinars, workflows, type FunnelAssets, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { brandPageTheme } from "./brand-kit";
import { deleteWorkflow, getWorkflow, saveWorkflow, setWorkflowStatus, stepsWithPlaceholders } from "./automations";
import { findPlaceholders, listPlaceholders } from "./placeholders";
import { copyName } from "./duplicates";
import { funnelWorkflowFolder } from "./workflow-folders";
import { emptyAutomationsReport, syncFunnelAutomations, type AutomationsReport } from "./funnel-automation-sync";
import { isGoogleDriveLink } from "./course-video";
import { assertNoNewDriveVideo } from "./drive-video";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { createForm, deleteForm, setFormStatus } from "./forms";
import { FORM_PURPOSE_EVENTS } from "./form-schema";
import { newInboundKey } from "./inbound-webhook";
import { TEMPLATES } from "./funnel-templates";
import type { ChecklistItem, FunnelTemplate, TemplateContext, TemplateIds } from "./funnel-templates/types";
import {
  FUNNEL_CUSTOM_VALUES,
  FUNNEL_KINDS,
  funnelMergeFields,
  missingJoinLink,
  funnelSettingsPatchSchema,
  funnelSettingsSchema,
  isFunnelKind,
  parseFunnelSettings,
  PLACEHOLDER_LEAD,
  type FunnelSettings,
  type FunnelSettingsPatch,
  type FunnelKind,
} from "./funnel-settings";
import type { PageContent } from "./page-schema";
import { createPage, publishPage, unpublishPage, withIds } from "./pages";
import type { ProviderKey } from "./payment-provider-base";
import { alignFunnelProductGateways, createProduct, defaultOneTimeGateway, connectedGateways, PAYMENT_PROVIDERS } from "./payments";
import { gatewayTakes, PAYPAL_CURRENCIES } from "./paypal";
import { createPipeline } from "./pipelines";
import { getAgencyUsage, type PlanKey } from "./plans";
import { slugify } from "./tenancy";
import { appOrigin } from "./trigger-links";
import { firstNextStep } from "./funnel-next-step";
import { checkoutLinkOn, funnelLiveHost, isCheckoutLinkOf } from "./next-step";
import { webinarJoinPath } from "./webinars";
import { deletePages } from "./websites";
import { createWebinar } from "./webinars";
import { REMINDER_KINDS } from "./webinar-interactions";
import { pageShowsCalendar } from "./page-calendar";

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** Funnels per client account, by plan (null = unlimited). */
export const FUNNEL_LIMITS: Record<PlanKey, number | null> = { free: 10, starter: 50, pro: 200, unlimited: null };

const ADMIN_ONLY = "Only admins can create and change funnels (they create automations and custom values).";

export async function listFunnels(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: funnels.id, name: funnels.name, type: funnels.type, status: funnels.status, settings: funnels.settings, assets: funnels.assets, createdAt: funnels.createdAt, publishedAt: funnels.publishedAt })
    .from(funnels)
    .where(eq(funnels.subAccountId, subAccountId))
    .orderBy(desc(funnels.createdAt));
}

export type FunnelDetail = Awaited<ReturnType<typeof getFunnel>>;

/** A funnel with its steps, what it created, and its setup checklist. */
export async function getFunnel(tx: UserTx, subAccountId: string, funnelId: string) {
  const [f] = await tx.select().from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) return null;
  const settings = parseFunnelSettings(f.settings);
  const assets = f.assets ?? {};
  const steps = await tx
    .select({ id: funnelSteps.id, key: funnelSteps.key, name: funnelSteps.name, kind: funnelSteps.kind, position: funnelSteps.position, pageId: funnelSteps.pageId, refId: funnelSteps.refId, url: funnelSteps.url, slug: pages.slug, publishedAt: pages.publishedAt })
    .from(funnelSteps)
    .leftJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(eq(funnelSteps.funnelId, f.id))
    .orderBy(asc(funnelSteps.position));
  const formIds = assets.formIds ?? [];
  const workflowIds = assets.workflowIds ?? [];
  const [formRows, workflowRows, pipelineRows, webinarRows] = await Promise.all([
    formIds.length ? tx.select({ id: forms.id, name: forms.name, status: forms.status }).from(forms).where(inArray(forms.id, formIds)) : [],
    workflowIds.length ? tx.select({ id: workflows.id, name: workflows.name, status: workflows.status }).from(workflows).where(inArray(workflows.id, workflowIds)).catch(() => []) : [],
    assets.pipelineId ? tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(eq(pipelines.id, assets.pipelineId)).catch(() => []) : [],
    assets.webinarId ? tx.select({ id: webinars.id, title: webinars.title, status: webinars.status, joinUrl: webinars.joinUrl }).from(webinars).where(eq(webinars.id, assets.webinarId)).catch(() => []) : [],
  ]);
  const template = isFunnelKind(f.type) ? TEMPLATES[f.type] : undefined;
  const checklist: (ChecklistItem & { done: boolean; manual: boolean })[] = (template?.checklist({ settings, webinarId: assets.webinarId ?? null }) ?? []).map((item) => {
    if (item.key === "publish") return { ...item, done: f.status === "published", manual: false };
    return { ...item, manual: item.done === undefined && !item.todo, done: item.done ?? (f.checklist ?? {})[item.key] === true };
  });
  return {
    id: f.id,
    name: f.name,
    type: f.type as FunnelKind,
    status: f.status as "draft" | "published",
    publishedAt: f.publishedAt,
    settings,
    /** The site domain picked for its links; null = automatic (primarySiteDomain). */
    domainId: f.domainId,
    assets,
    steps,
    forms: formRows,
    workflows: workflowRows.sort((a, b) => workflowIds.indexOf(a.id) - workflowIds.indexOf(b.id)),
    pipeline: pipelineRows[0] ?? null,
    webinar: webinarRows[0] ?? null,
    tags: assets.tags ?? [],
    checklist,
    whatsappTemplates: settings.whatsappChannel === "api" ? (template?.whatsappTemplates ?? []) : [],
    merge: funnelMergeFields(f.name, settings, null, trackedJoinLink(assets.webinarId)),
  };
}

function rethrow(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY);
  if (isUniqueViolation(error)) throw new UserFacingError("A funnel with that name already exists.");
  throw error;
}

async function uniqueFunnelName(tx: UserTx, subAccountId: string, base: string) {
  const taken = new Set((await tx.select({ name: funnels.name }).from(funnels).where(eq(funnels.subAccountId, subAccountId))).map((r) => r.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} (${i})`.toLowerCase())) return `${base} (${i})`;
}

async function uniqueSlug(tx: UserTx, subAccountId: string, base: string) {
  const rows = await tx.select({ slug: pages.slug }).from(pages).where(eq(pages.subAccountId, subAccountId));
  const taken = new Set(rows.map((r) => r.slug));
  const clean = base.slice(0, 60).replace(/-+$/, "") || "funnel";
  if (!taken.has(clean)) return clean;
  for (let i = 2; ; i++) if (!taken.has(`${clean}-${i}`)) return `${clean}-${i}`;
}

/** Writes the funnel's links to the standard custom values ({{custom_values.whatsapp_group_link}} …). */
/** Zoom / Meet rooms: the linked webinar's tracked join link (attendance is logged on the way in). */
function trackedJoinLink(webinarId: string | null | undefined) {
  const origin = appOrigin();
  return webinarId && origin ? `${origin}${webinarJoinPath(webinarId)}` : null;
}

/**
 * The account-wide {{custom_values.*}} a funnel keeps (FUNNEL_CUSTOM_VALUES). They're shared by every funnel in the
 * account, so a funnel never blanks one another funnel filled, and a new funnel (`fillOnly`) only fills empty ones.
 */
async function writeCustomValues(tx: UserTx, scope: Omit<Scope, "userId">, name: string, settings: FunnelSettings, webinarId?: string | null, opts: { fillOnly?: boolean } = {}) {
  // Without its Zoom / Meet link yet, a funnel doesn't take the shared join_link over from another funnel.
  const merge = funnelMergeFields(name, settings, null, settings.joinLink ? trackedJoinLink(webinarId) : null);
  for (const cv of FUNNEL_CUSTOM_VALUES) {
    const value = merge[cv.field] ?? "";
    const [existing] = await tx.select({ id: customValues.id, value: customValues.value }).from(customValues).where(and(eq(customValues.subAccountId, scope.subAccountId), eq(customValues.key, cv.key)));
    if (!existing) await tx.insert(customValues).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, key: cv.key, name: cv.name, value, folder: "Funnels" });
    else if (value && value !== existing.value && !(opts.fillOnly && existing.value)) await tx.update(customValues).set({ value }).where(eq(customValues.id, existing.id));
  }
}

/** The linked webinar follows the funnel: time, length, offer and host. Its own reminder emails stay off. */
async function syncWebinar(tx: UserTx, webinarId: string, name: string, s: FunnelSettings) {
  const reminders = Object.fromEntries(REMINDER_KINDS.map(({ key }) => [key, { enabled: false }]));
  const [w] = await tx.select({ room: webinars.room }).from(webinars).where(eq(webinars.id, webinarId));
  if (!w) return;
  await tx
    .update(webinars)
    .set({
      title: (s.eventTitle || name).slice(0, 200),
      kind: "live",
      startsAt: s.eventStart ? new Date(s.eventStart) : null,
      timezone: s.timezone,
      durationMinutes: s.durationMinutes,
      offer: s.offerLink ? { label: "Get the offer", url: s.offerLink, atMinute: Math.max(1, s.durationMinutes - 15) } : null,
      reminders,
      // Zoom / Meet: the tracked join link logs attendance and sends people there.
      joinUrl: s.room !== "in_app" && s.joinLink.startsWith("https://") ? s.joinLink : null,
      room: { ...(w.room ?? {}), ...(s.hostName ? { hostName: s.hostName } : {}), outside: s.room === "in_app" ? undefined : s.room },
    })
    .where(eq(webinars.id, webinarId));
}

async function createLinkedWebinar(tx: UserTx, scope: Scope, name: string, s: FunnelSettings) {
  const id = await createWebinar(tx, scope, (s.eventTitle || name).slice(0, 200));
  await syncWebinar(tx, id, name, s);
  return id;
}

/** "₹99", "Rs. 1,499", "99" → 99 (rupees); null when there's no usable price. */
export function priceAmount(price: string): number | null {
  const m = price.replace(/,/g, "").match(/\d+(?:\.\d{1,2})?/);
  const n = m ? Number(m[0]) : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 1_000_000 ? n : null;
}

function templateFor(type: string): FunnelTemplate {
  const t = isFunnelKind(type) ? TEMPLATES[type] : undefined;
  if (!t) throw new UserFacingError(`The ${isFunnelKind(type) ? FUNNEL_KINDS[type].label : type} template is coming next. Pick Free webinar for now.`);
  return t;
}

/** What was passed: keys without a value are dropped, so they can't replace a saved setting. */
const definedOnly = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export const createFunnelInput = z.object({
  type: z.string().refine(isFunnelKind, "Pick a funnel type"),
  name: z.string().trim().min(1, "Name the funnel").max(80),
  settings: funnelSettingsPatchSchema.default({}),
  /** The site domain its links use (setFunnelDomain); none: automatic. */
  domainId: z.string().uuid().nullish(),
});

/**
 * Creates a funnel from its template in one transaction (the caller's): pipeline and stages, the
 * linked webinar, forms, pages, automations, steps and custom values, all as drafts. Names are
 * made unique ("Name (2)"). Nothing sends until the funnel is published.
 */
export async function instantiateFunnelTemplate(tx: UserTx, scope: Scope, input: z.input<typeof createFunnelInput>, now = new Date()) {
  const d = createFunnelInput.parse(input);
  const template = templateFor(d.type);
  try {
    const usage = await getAgencyUsage(tx, scope.agencyId);
    const limit = FUNNEL_LIMITS[usage.plan];
    if (limit !== null) {
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(funnels).where(eq(funnels.subAccountId, scope.subAccountId));
      if (n >= limit) throw new UserFacingError(`Your plan allows ${limit} funnels per client account. Ask your platform admin to upgrade.`);
    }
    const name = await uniqueFunnelName(tx, scope.subAccountId, d.name);
    // Only the settings the caller passed replace the template's defaults (e.g. a paid funnel's price).
    const settings = parseFunnelSettings({ ...template.defaults(now), ...definedOnly(d.settings) });
    assertNoNewDriveVideo(settings.videoUrl);
    if (d.domainId) await liveSiteDomain(tx, scope.subAccountId, d.domainId);
    const [row] = await tx
      .insert(funnels)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name, type: template.type, settings, domainId: d.domainId ?? null, createdBy: scope.userId })
      .returning({ id: funnels.id });
    const funnelId = row!.id;
    const base = { agencyId: scope.agencyId, subAccountId: scope.subAccountId };

    // Pipeline and stages.
    const ids: TemplateIds = { subAccountId: scope.subAccountId, pipelineId: null, stages: {}, webinarId: null, forms: {}, pagePaths: {} };
    if (template.pipeline) {
      ids.pipelineId = await createPipeline(tx, base, { name, stages: template.pipeline.stages.map((s) => s.name) });
      const stages = await tx.select({ id: pipelineStages.id, position: pipelineStages.position }).from(pipelineStages).where(eq(pipelineStages.pipelineId, ids.pipelineId)).orderBy(asc(pipelineStages.position));
      template.pipeline.stages.forEach((s, i) => {
        if (stages[i]) ids.stages[s.key] = stages[i]!.id;
      });
    }
    // The webinar, with its built-in reminders off: the funnel's automations send them. With Zoom or
    // Meet it records registrations and attendance (through the tracked join link).
    if (template.webinar) ids.webinarId = await createLinkedWebinar(tx, scope, name, settings);

    // Forms (paused until the funnel is published).
    for (const f of template.forms) {
      const id = await createForm(tx, scope, `${name}: ${f.name}`.slice(0, 120), {
        fields: f.fields,
        settings: {
          submitLabel: f.submitLabel,
          successMessage: f.successMessage,
          tags: f.tags,
          ...(f.saveFirstStep ? { saveFirstStep: true } : {}),
          // Assessments and applications send SubmitApplication, so the opt-in before them stays the one Lead.
          ...(f.purpose ? { purpose: f.purpose, metaEvent: FORM_PURPOSE_EVENTS[f.purpose] ?? "Lead" } : {}),
          // Template forms take the look of the funnel page they're on (pop-ups and embeds included).
          theme: { preset: "light", matchPage: true },
        },
      });
      await setFormStatus(tx, scope.subAccountId, id, "paused");
      ids.forms[f.key] = id;
    }

    // Pages (drafts).
    const ctx: TemplateContext = { funnelName: name, settings, ids };
    const funnelSlug = slugify(name).slice(0, 50) || "funnel";
    // Every page starts in the account's brand (colour and font), so all steps, their forms and the booking match.
    const brandTheme = await brandPageTheme(tx, scope.subAccountId);
    const pageIds: Record<string, string> = {};
    const pageContents: Record<string, PageContent> = {};
    for (const step of template.steps) {
      if (step.kind !== "page" || !step.page) continue;
      const p = step.page(ctx);
      const slug = await uniqueSlug(tx, scope.subAccountId, step.slugSuffix ? `${funnelSlug}-${step.slugSuffix}` : funnelSlug);
      const popupForm = p.popupForm ? ids.forms[p.popupForm] : undefined;
      const content: PageContent = {
        theme: { ...brandTheme, ...p.theme },
        seo: { title: settings.eventTitle || name, description: "" },
        sections: withIds(p.sections),
        popup: popupForm ? { formId: popupForm, heading: p.popup?.heading ?? "Your details", subheading: p.popup?.subheading ?? null } : null,
      };
      const created = await createPage(tx, scope, { title: `${name}: ${p.title}`.slice(0, 120), slug, content });
      pageIds[step.key] = created.id;
      pageContents[step.key] = content;
      ids.pagePaths[step.key] = `/p/${scope.subAccountId}/${created.slug}`;
    }
    // "{{step.<key>}}" in a page: that page step's address (e.g. the watch page's button to the booking page).
    for (const [key, content] of Object.entries(pageContents)) {
      const json = JSON.stringify(content);
      if (!json.includes("{{step.")) continue;
      const filled = JSON.parse(json.replace(/\{\{\s*step\.([a-z_]+)\s*\}\}/g, (_, k: string) => ids.pagePaths[k] ?? "#")) as PageContent;
      await tx.update(pages).set({ content: filled }).where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, pageIds[key]!)));
    }
    // The funnel's own product (paid VSL): archived until the funnel is published; its checkout is the offer link.
    let productId: string | null = null;
    if (template.product && !settings.offerProductId) {
      const origin = appOrigin();
      const path = ids.pagePaths[template.product.redirectStep];
      productId = await createProduct(tx, base, {
        name: template.product.name(ctx).slice(0, 200),
        description: null,
        price: priceAmount(settings.price) ?? 99,
        currency: "INR",
        provider: await defaultOneTimeGateway(tx, scope.subAccountId),
        tags: [],
        successMessage: null,
        redirectUrl: origin && path ? `${origin}${path}` : null,
        courseId: null,
        communityId: null,
      });
      await tx.update(products).set({ status: "archived" }).where(and(eq(products.subAccountId, scope.subAccountId), eq(products.id, productId)));
      settings.offerProductId = productId;
      // On the app's address while the pages are drafts; publishing moves it onto the funnel's live domain.
      settings.offerLink = checkoutLinkOn(await funnelLiveHost(tx, funnelId), productId);
      await tx.update(funnels).set({ settings }).where(eq(funnels.id, funnelId));
    }
    // Automations (drafts), in a folder named after the funnel.
    const wfIds: Record<string, string> = {};
    const folderId = template.workflows.length ? await funnelWorkflowFolder(tx, scope, name) : null;
    for (const wf of template.workflows) {
      const built = wf.build(ctx);
      const [w] = await tx
        .insert(workflows)
        .values({ ...base, name: `${name}: ${wf.name}`.slice(0, 120), trigger: built.trigger, steps: built.steps, exitOn: built.exitOn ?? [], folderId, createdBy: scope.userId })
        .returning({ id: workflows.id });
      wfIds[wf.key] = w!.id;
    }

    // Steps, in order.
    let position = 0;
    for (const step of template.steps) {
      const refId = step.kind === "webinar" ? ids.webinarId : null;
      await tx.insert(funnelSteps).values({ ...base, funnelId, position: position++, key: step.key, name: step.name, kind: step.kind, pageId: pageIds[step.key] ?? null, refId, url: step.url ?? null });
    }
    // Forms go to their next step after submitting (e.g. the thank-you page or the checkout).
    await syncFormRedirects(tx, funnelId, template, settings, ids.forms);

    await writeCustomValues(tx, base, name, settings, ids.webinarId, { fillOnly: true });
    const assets: FunnelAssets = {
      formIds: Object.values(ids.forms),
      forms: ids.forms,
      workflowIds: Object.values(wfIds),
      workflows: wfIds,
      pipelineId: ids.pipelineId,
      stageIds: ids.stages,
      webinarId: ids.webinarId,
      tags: template.tags,
      customValueKeys: FUNNEL_CUSTOM_VALUES.map((c) => c.key),
      ...(productId ? { productId } : {}),
    };
    await tx.update(funnels).set({ assets }).where(eq(funnels.id, funnelId));
    return { id: funnelId, name };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Where each of the funnel's forms sends people: the next step after the page that shows the form,
 * in the funnel's current order (a page, or a checkout or link step whose link is set; while the
 * funnel is live, pages not yet published are skipped). A form not shown on any step falls back to
 * the template's choice (its setting, e.g. the checkout, or its redirect step). Full https:// links,
 * as the form builder requires. Disqualified answers go to the template's "not a fit" page (the
 * rules themselves are for the user to set).
 */
/** True when a page shows the form (kept here, not in funnel-steps, which imports this module). */
function pageShowsForm(content: unknown, formId: string): boolean {
  if (JSON.stringify(content).includes(`"formId":"${formId}"`)) return true;
  const html = (content as { html?: unknown }).html;
  if (typeof html !== "string") return false;
  const id = formId.toLowerCase();
  const h = html.toLowerCase();
  return h.includes(`#popup:${id}`) || new RegExp(`data-asr-(?:popup|form|embed)\\s*=\\s*["']${id}["']`).test(h);
}

async function syncFormRedirects(tx: UserTx, funnelId: string, template: FunnelTemplate | undefined, settings: FunnelSettings, formsByKey: Record<string, string>) {
  const origin = appOrigin();
  const [f] = await tx.select({ name: funnels.name, status: funnels.status, subAccountId: funnels.subAccountId, assets: funnels.assets }).from(funnels).where(eq(funnels.id, funnelId));
  if (!f) return;
  const steps = await tx
    .select({ key: funnelSteps.key, kind: funnelSteps.kind, url: funnelSteps.url, slug: pages.slug, content: pages.content, publishedAt: pages.publishedAt })
    .from(funnelSteps)
    .leftJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(eq(funnelSteps.funnelId, funnelId))
    .orderBy(asc(funnelSteps.position), asc(funnelSteps.createdAt));
  const full = (slug: string | null | undefined) => (slug && origin ? `${origin}/p/${f.subAccountId}/${slug}` : null);
  const pagePath = (key: string | undefined) => full(steps.find((s) => s.key === key)?.slug);
  const merge = funnelMergeFields(f.name, settings, null, trackedJoinLink(f.assets?.webinarId));
  /** The next step after index i that can take a visitor (while the funnel is live, only published pages). */
  const nextAfter = (i: number) =>
    firstNextStep(
      steps.slice(i + 1).map((s) => ({ key: s.key, kind: s.kind, url: s.url, slug: f.status !== "published" || s.publishedAt ? s.slug : null })),
      { origin, subAccountId: f.subAccountId, merge },
    );
  // Where a form is shown: a section page's pop-up or form section, or an HTML page's data-asr-popup / form / embed.
  const shownAt = (formId: string) => steps.findIndex((s) => s.kind === "page" && s.content && pageShowsForm(s.content, formId));
  const templateForms = new Map((template?.forms ?? []).map((tf) => [tf.key, tf]));
  for (const [key, formId] of Object.entries(formsByKey)) {
    const tf = templateForms.get(key);
    const patch: Record<string, unknown> = {};
    const at = shownAt(formId);
    // On a page with a booking calendar the form only saves their details: the calendar goes on once they've booked.
    const booking = at >= 0 && pageShowsCalendar(steps[at]!.content);
    const next = at >= 0 && !booking ? nextAfter(at) : null;
    if (booking) patch.redirectUrl = null;
    else if (next) patch.redirectUrl = next;
    else if (tf?.redirectSetting) patch.redirectUrl = settings[tf.redirectSetting] || pagePath(tf.redirectStep);
    else if (tf?.redirectStep) patch.redirectUrl = pagePath(tf.redirectStep);
    if (tf?.disqualifyStep) {
      const [row] = await tx.select({ settings: forms.settings }).from(forms).where(eq(forms.id, formId));
      const dq = ((row?.settings ?? {}) as { disqualify?: Record<string, unknown> }).disqualify ?? {};
      patch.disqualify = { rules: [], tags: ["disqualified"], message: "Thanks for applying. Based on your answers, this isn't the right fit right now.", ...dq, redirectUrl: pagePath(tf.disqualifyStep) };
    }
    if (Object.keys(patch).length) await tx.update(forms).set({ settings: sql`${forms.settings} || ${JSON.stringify(patch)}::jsonb` }).where(eq(forms.id, formId));
  }
  // Other forms a step's page shows (written into a custom page's HTML, or added later) also go on to the next step,
  // unless someone chose another page: only an empty redirect, or one to a page of this funnel, is replaced. On a page
  // with a booking calendar they stay on the page instead (a redirect to a page of this funnel is cleared).
  const own = new Set(Object.values(formsByKey));
  const stepUrls = new Set(steps.map((s) => full(s.slug)).filter((u): u is string => !!u));
  const done = new Set<string>();
  for (const [i, s] of steps.entries()) {
    if (s.kind !== "page" || !s.content) continue;
    const booking = pageShowsCalendar(s.content);
    const next = booking ? null : nextAfter(i);
    if (!next && !booking) continue;
    for (const formId of shownFormIds(s.content)) {
      if (own.has(formId) || done.has(formId)) continue;
      done.add(formId);
      const [row] = await tx.select({ settings: forms.settings }).from(forms).where(and(eq(forms.id, formId), eq(forms.subAccountId, f.subAccountId)));
      if (!row) continue;
      const current = ((row.settings ?? {}) as { redirectUrl?: string | null }).redirectUrl?.trim() || null;
      if (current === next || (current && !stepUrls.has(current.split(/[?#]/)[0]!))) continue;
      await tx.update(forms).set({ settings: sql`${forms.settings} || ${JSON.stringify({ redirectUrl: next })}::jsonb` }).where(eq(forms.id, formId));
    }
  }
}

/** The forms a page shows: form sections and pop-ups, and an HTML page's data-asr-form / popup / embed. */
function shownFormIds(content: unknown): string[] {
  const ids = new Set<string>();
  for (const m of JSON.stringify(content ?? {}).matchAll(/"formId":"([0-9a-f-]{36})"/gi)) ids.add(m[1]!.toLowerCase());
  const html = (content as { html?: unknown } | null)?.html;
  if (typeof html === "string") for (const m of html.matchAll(/data-asr-(?:popup|form|embed)\s*=\s*["']([0-9a-f-]{36})["']|#popup:([0-9a-f-]{36})/gi)) ids.add((m[1] ?? m[2])!.toLowerCase());
  return [...ids];
}

/** Re-points the funnel's forms after its steps change (order, pages, links). */
export async function syncFunnelFormRedirects(tx: UserTx, subAccountId: string, funnelId: string) {
  const [f] = await tx.select().from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) return;
  const template = isFunnelKind(f.type) ? TEMPLATES[f.type] : undefined;
  await syncFormRedirects(tx, funnelId, template, parseFunnelSettings(f.settings), f.assets?.forms ?? {});
}

/** Page step key → its public path. */
async function funnelPagePaths(tx: UserTx, subAccountId: string, funnelId: string) {
  const rows = await tx.select({ key: funnelSteps.key, slug: pages.slug }).from(funnelSteps).innerJoin(pages, eq(pages.id, funnelSteps.pageId)).where(eq(funnelSteps.funnelId, funnelId));
  return Object.fromEntries(rows.map((p) => [p.key, `/p/${subAccountId}/${p.slug}`]));
}

type AnyTrigger = { type: string; formId?: string | null; formIds?: string[] };

/** A funnel's form automation (started by one of its forms) also starts on the forms added to the funnel later. */
function withLinkedForms<T extends AnyTrigger>(trigger: T, linked: string[]): T {
  if (!["form_submitted", "form_started", "form_ai_approved", "form_ai_rejected"].includes(trigger.type) || !linked.length) return trigger;
  const current = [...(trigger.formIds ?? []), ...(trigger.formId ? [trigger.formId] : [])];
  // A trigger on any form already covers them.
  if (!current.length) return trigger;
  return { ...trigger, formId: null, formIds: [...new Set([...current, ...linked])].slice(0, 50) };
}

/**
 * Adds a form made later (e.g. the real sales form of a funnel built with the MCP connector) to a funnel: it's
 * listed with the funnel's forms (paused and resumed with it), and, with `wire`, the funnel's form automations
 * (the ones a template form starts, such as creating the deal) start on it too, also after they're rebuilt.
 * Returns the automations that now start on it.
 */
export async function addFormToFunnel(tx: UserTx, subAccountId: string, funnelId: string, formId: string, opts: { wire?: boolean } = {}) {
  const [f] = await tx.select({ assets: funnels.assets }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) throw new UserFacingError("No funnel with that id.");
  const wire = opts.wire ?? true;
  const assets: FunnelAssets = { ...(f.assets ?? {}) };
  assets.formIds = [...new Set([...(assets.formIds ?? []), formId])];
  if (wire) assets.linkedFormIds = [...new Set([...(assets.linkedFormIds ?? []), formId])];
  const rows = await tx.update(funnels).set({ assets }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
  if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
  const wired: { id: string; name: string }[] = [];
  if (!wire) return { wired };
  for (const id of assets.workflowIds ?? []) {
    const wf = await getWorkflow(tx, subAccountId, id);
    if (!wf) continue;
    const next = withLinkedForms(wf.trigger as AnyTrigger, [formId]);
    if (next === wf.trigger || JSON.stringify(next) === JSON.stringify(wf.trigger)) continue;
    await saveWorkflow(tx, subAccountId, id, { name: wf.name, trigger: next as typeof wf.trigger, steps: wf.steps, exitOn: wf.exitOn });
    wired.push({ id: wf.id, name: wf.name });
  }
  return { wired };
}

/** The ids a template's automations are built with, from what the funnel created. */
function templateIds(subAccountId: string, assets: FunnelAssets, pagePaths: Record<string, string>, webinarId = assets.webinarId ?? null): TemplateIds {
  return { subAccountId, pipelineId: assets.pipelineId ?? null, stages: assets.stageIds ?? {}, webinarId, forms: assets.forms ?? {}, pagePaths };
}

/**
 * "Reset automations to template" (docs/FUNNELS.md "Settings and the funnel's automations"): builds each of the
 * template's automations again from the funnel's current settings, replacing every edit to them. Only ever run when
 * someone asks for it; each automation's previous version stays in its History (Restore brings it back). Automations
 * added to the funnel by hand, and template ones that were deleted, are left alone.
 */
export async function resetFunnelAutomations(tx: UserTx, scope: Scope, funnelId: string): Promise<{ reset: { id: string; name: string }[] }> {
  try {
    const [f] = await tx.select().from(funnels).where(and(eq(funnels.subAccountId, scope.subAccountId), eq(funnels.id, funnelId)));
    if (!f) throw new UserFacingError("That funnel no longer exists.");
    const template = isFunnelKind(f.type) ? TEMPLATES[f.type] : undefined;
    if (!template) throw new UserFacingError("This funnel wasn't made from a template, so there's nothing to reset to.");
    // Only admins change funnels (RLS): an update that touches no row means they can't.
    const rows = await tx.update(funnels).set({ assets: f.assets }).where(and(eq(funnels.subAccountId, scope.subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    const assets: FunnelAssets = { ...(f.assets ?? {}) };
    const settings = parseFunnelSettings(f.settings);
    const ids = templateIds(scope.subAccountId, assets, await funnelPagePaths(tx, scope.subAccountId, funnelId));
    const reset: { id: string; name: string }[] = [];
    for (const wf of template.workflows) {
      const id = assets.workflows?.[wf.key];
      if (!id || !(await getWorkflow(tx, scope.subAccountId, id))) continue;
      const built = wf.build({ funnelName: f.name, settings, ids });
      const name = `${f.name}: ${wf.name}`.slice(0, 120);
      await saveWorkflow(tx, scope.subAccountId, id, { name, trigger: withLinkedForms(built.trigger, assets.linkedFormIds ?? []), steps: built.steps, exitOn: built.exitOn ?? [] });
      reset.push({ id, name });
    }
    return { reset };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Saves the funnel's settings: the linked webinar follows, and the custom values are rewritten. The funnel's
 * automations only change where they point at what changed (the booking calendar, the product, the linked webinar,
 * the WhatsApp channel on WhatsApp steps); everyone's edits stay (`syncFunnelAutomations`, docs/FUNNELS.md "Settings
 * and the funnel's automations"). Changes that need the person's OK throw `AutomationChangesNeedConfirm` unless
 * `confirmAutomationChanges`; nothing is saved then. The webinar room and the lead-gen delivery email change only
 * while the funnel is a draft.
 */
export async function saveFunnelSettings(tx: UserTx, scope: Scope, funnelId: string, input: z.input<typeof funnelSettingsSchema>, opts: { confirmAutomationChanges?: boolean } = {}): Promise<{ automations: AutomationsReport }> {
  let next = funnelSettingsSchema.parse(input);
  try {
    const [f] = await tx.select().from(funnels).where(and(eq(funnels.subAccountId, scope.subAccountId), eq(funnels.id, funnelId)));
    if (!f) throw new UserFacingError("That funnel no longer exists.");
    const prev = parseFunnelSettings(f.settings);
    // Tracking (dataset, head/body code) is saved from its own tab; a settings save that doesn't send it keeps it.
    next = {
      ...next,
      metaDatasetId: input.metaDatasetId ?? prev.metaDatasetId,
      headCode: input.headCode ?? prev.headCode,
      bodyCode: input.bodyCode ?? prev.bodyCode,
      autoEvents: input.autoEvents ? next.autoEvents : prev.autoEvents,
      // The "Book your call" delay is edited on the watch page (docs/FUNNELS.md); a save that doesn't send it keeps it.
      bookAfterMinutes: input.bookAfterMinutes === undefined ? prev.bookAfterMinutes : next.bookAfterMinutes,
    };
    // The funnel's own checkout link follows its live domain (docs/FUNNELS.md "Checkout on your domain").
    if (next.offerProductId && isCheckoutLinkOf(next.offerLink, next.offerProductId)) next = { ...next, offerLink: checkoutLinkOn(await funnelLiveHost(tx, funnelId), next.offerProductId) };
    // No new Google Drive VSL videos (docs/FUNNELS.md "Videos for VSLs and webinars"); a saved one can stay.
    assertNoNewDriveVideo(next.videoUrl, [prev.videoUrl]);
    const template = isFunnelKind(f.type) ? TEMPLATES[f.type] : undefined;
    const assets: FunnelAssets = { ...(f.assets ?? {}) };
    const structural = prev.room !== next.room || (f.type === "lead_gen" && prev.sendResourceEmail !== next.sendResourceEmail);
    if (structural && f.status === "published") throw new UserFacingError("Unpublish the funnel first to change the webinar room or the delivery email.");
    // Funnels made before Zoom / Meet rooms had a linked webinar get one while they're a draft.
    if (template?.webinar && !assets.webinarId && (next.room === "in_app" || f.status === "draft")) assets.webinarId = await createLinkedWebinar(tx, scope, f.name, next);
    else if (assets.webinarId) await syncWebinar(tx, assets.webinarId, f.name, next);
    const rows = await tx.update(funnels).set({ settings: next, assets }).where(and(eq(funnels.subAccountId, scope.subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    if (assets.webinarId && assets.webinarId !== f.assets?.webinarId) await tx.update(funnelSteps).set({ refId: assets.webinarId }).where(and(eq(funnelSteps.funnelId, funnelId), eq(funnelSteps.kind, "webinar")));
    // The automations only change where they point at what changed; edits stay (syncFunnelAutomations).
    const repointed = prev.offerProductId !== next.offerProductId || prev.calendarId !== next.calendarId || prev.whatsappChannel !== next.whatsappChannel;
    let automations = emptyAutomationsReport();
    if (template && (structural || repointed || assets.webinarId !== f.assets?.webinarId)) {
      const pagePaths = await funnelPagePaths(tx, scope.subAccountId, funnelId);
      automations = await syncFunnelAutomations(tx, scope.subAccountId, {
        template,
        funnelName: f.name,
        prev: { settings: prev, ids: templateIds(scope.subAccountId, assets, pagePaths, f.assets?.webinarId ?? null) },
        next: { settings: next, ids: templateIds(scope.subAccountId, assets, pagePaths) },
        workflows: assets.workflows ?? {},
        withLinkedForms: (t) => withLinkedForms(t, assets.linkedFormIds ?? []),
        confirmed: !!opts.confirmAutomationChanges,
      });
    }
    // The funnel's own product follows its price.
    const amount = priceAmount(next.price);
    if (assets.productId && prev.price !== next.price && amount !== null) await tx.update(products).set({ amount: Math.round(amount * 100) }).where(and(eq(products.subAccountId, scope.subAccountId), eq(products.id, assets.productId)));
    if (prev.calendarId !== next.calendarId) await repointBookingSections(tx, scope.subAccountId, funnelId, prev.calendarId || null, next.calendarId || null);
    await syncFormRedirects(tx, funnelId, template, next, assets.forms ?? {});
    await writeCustomValues(tx, scope, f.name, next, assets.webinarId);
    return { automations };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Changes only the settings that are passed; every other saved setting (tracking and automatic events included) stays as
 * it is. For callers that don't send the whole settings form (MCP `update_funnel`).
 */
export async function updateFunnelSettings(tx: UserTx, scope: Scope, funnelId: string, changes: FunnelSettingsPatch, opts: { confirmAutomationChanges?: boolean } = {}): Promise<{ automations: AutomationsReport }> {
  const patch = definedOnly(funnelSettingsPatchSchema.parse(changes));
  // Locked while it changes, so two changes at once both keep what the other saved.
  const [f] = await tx.select({ settings: funnels.settings }).from(funnels).where(and(eq(funnels.subAccountId, scope.subAccountId), eq(funnels.id, funnelId))).for("update");
  if (!f) throw new UserFacingError("No funnel with that id.");
  if (!Object.keys(patch).length) return { automations: emptyAutomationsReport() };
  return saveFunnelSettings(tx, scope, funnelId, { ...parseFunnelSettings(f.settings), ...patch }, opts);
}

/**
 * The funnel's booking pages show the booking calendar picked in its settings: booking sections that showed the
 * previous one (or none yet, as the template makes them) switch to the new one, live pages included. A section
 * someone pointed at another calendar in the page editor keeps it.
 */
async function repointBookingSections(tx: UserTx, subAccountId: string, funnelId: string, from: string | null, to: string | null) {
  const rows = await tx
    .select({ id: pages.id, content: pages.content, publishedContent: pages.publishedContent })
    .from(funnelSteps)
    .innerJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.funnelId, funnelId)));
  const swap = (c: Record<string, unknown> | null) => {
    const sections = (c as { sections?: { type?: string; calendarId?: string | null }[] } | null)?.sections;
    if (!c || !Array.isArray(sections)) return null;
    let changed = false;
    const next = sections.map((s) => {
      if (s?.type !== "booking" || (s.calendarId ?? null) !== from) return s;
      changed = true;
      return { ...s, calendarId: to };
    });
    return changed ? { ...c, sections: next } : null;
  };
  for (const r of rows) {
    const content = swap(r.content);
    const published = swap(r.publishedContent);
    if (content || published) await tx.update(pages).set({ ...(content ? { content } : {}), ...(published ? { publishedContent: published } : {}) }).where(eq(pages.id, r.id));
  }
}

export async function setFunnelChecklistItem(tx: UserTx, subAccountId: string, funnelId: string, key: string, done: boolean) {
  const k = z.string().regex(/^[a-z0-9_]{1,40}$/).parse(key);
  try {
    await tx
      .update(funnels)
      .set({ checklist: sql`${funnels.checklist} || ${JSON.stringify({ [k]: done })}::jsonb` })
      .where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Where placeholder copy ("[EDIT]" markers, the templates' [bracket placeholders]) is still left: the funnel's pages
 * (what visitors would see once it's live) and its automations (those messages are skipped, never sent).
 */
export async function funnelPlaceholders(tx: UserTx, subAccountId: string, workflowIds: string[], pageSteps: { name: string; pageId: string | null }[] = []) {
  const left: string[] = [];
  const pageIds = pageSteps.flatMap((s) => (s.pageId ? [s.pageId] : []));
  const rows = pageIds.length ? await tx.select({ id: pages.id, content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, pageIds))) : [];
  for (const s of pageSteps) {
    const row = rows.find((r) => r.id === s.pageId);
    const marks = row ? findPlaceholders(row.content) : [];
    if (marks.length) left.push(`Page “${s.name}”: ${listPlaceholders(marks)}`);
  }
  for (const id of workflowIds) {
    const wf = await getWorkflow(tx, subAccountId, id);
    if (!wf) continue;
    const n = stepsWithPlaceholders(wf.steps).length;
    if (n > 0) left.push(`Automation “${wf.name}”: ${n} ${n === 1 ? "step" : "steps"}`);
  }
  return left;
}

/**
 * The gateway the funnel's own product sells through, the connected gateways it can use, and those that can't take its
 * currency (PayPal and INR). Null: no product.
 */
export async function funnelGateway(tx: UserTx, subAccountId: string, productId: string | null | undefined): Promise<{ provider: ProviderKey; connected: ProviderKey[]; unsuitable: ProviderKey[]; currency: string } | null> {
  if (!productId) return null;
  const [p] = await tx.select({ provider: products.provider, currency: products.currency }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  if (!p) return null;
  const connected = (await connectedGateways(tx, subAccountId)).map((a) => a.provider);
  return { provider: p.provider as ProviderKey, connected: connected.filter((x) => gatewayTakes(x, p.currency)), unsuitable: connected.filter((x) => !gatewayTakes(x, p.currency)), currency: p.currency };
}

/**
 * When the funnel's own product sells through a payment gateway the account hasn't connected: what to tell the owner
 * (until then the checkout says "This product isn't available for purchase right now"). Null when it's fine.
 */
export async function funnelGatewayWarning(tx: UserTx, subAccountId: string, productId: string | null | undefined): Promise<string | null> {
  const g = await funnelGateway(tx, subAccountId, productId);
  if (!g || g.connected.includes(g.provider)) return null;
  const name = PAYMENT_PROVIDERS[g.provider] ?? g.provider;
  if (g.connected.length) return `The checkout uses ${name}, which isn't connected. Pick a connected gateway in the funnel settings, or connect ${name} (Payments → Connect), before going live.`;
  if (g.unsuitable.length) return `PayPal is connected, but it can't take ${g.currency}. Connect another gateway (Payments → Connect) before going live, or sell a product priced in ${PAYPAL_CURRENCIES.join(", ")}.`;
  return `Connect a payment gateway (${(Object.keys(PAYMENT_PROVIDERS) as ProviderKey[]).filter((k) => gatewayTakes(k, g.currency)).map((k) => PAYMENT_PROVIDERS[k]).join(", ")}: Payments → Connect) before going live. Until then the checkout says the product isn't available.`;
}

/** Most problems listed for one live funnel on the funnels list (the rest are counted). */
const HEALTH_MAX = 3;

/**
 * What's wrong with each live funnel, for the funnels list's "Live, needs attention" badge (funnel id → problems, only
 * funnels with any): a step page that isn't published (or was deleted), placeholder copy on a live page (what
 * "Publish anyway" let through), and a checkout whose product is archived or sells through a payment gateway the
 * account hasn't connected. Three queries for the whole list, whatever its length: the live funnels' steps with their
 * pages' live texts that hold a "[" (picked out in the database, not whole pages), their checkout products, and the
 * connected gateways. `gateways: false` skips the gateway check
 * (only admins can see which gateways are connected; others would always be told there's none).
 */
export async function funnelListHealth(
  tx: UserTx,
  subAccountId: string,
  list: { id: string; status: string; settings?: unknown; assets?: FunnelAssets | null }[],
  opts: { gateways?: boolean } = {},
): Promise<Record<string, string[]>> {
  const live = list.filter((f) => f.status === "published");
  if (!live.length) return {};
  const steps = await tx
    .select({
      funnelId: funnelSteps.funnelId,
      name: funnelSteps.name,
      kind: funnelSteps.kind,
      pageId: funnelSteps.pageId,
      refId: funnelSteps.refId,
      page: pages.id,
      publishedAt: pages.publishedAt,
      isLive: sql<boolean>`${pages.publishedContent} is not null`,
      // Only the live copy's texts that have a "[" (where placeholders can be), not whole pages.
      bracketed: sql<string[] | null>`jsonb_path_query_array(${pages.publishedContent}, '$.** ? (@.type() == "string" && @ like_regex "[[]")')`,
    })
    .from(funnelSteps)
    .leftJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), inArray(funnelSteps.funnelId, live.map((f) => f.id))))
    .orderBy(asc(funnelSteps.position));

  // The product each funnel's checkout sells: its first checkout step's, else the offer product in its settings,
  // else the one the funnel made (Paid VSL), as the checkout and the funnel stats pick it.
  const productOf = new Map<string, string>();
  for (const f of live) {
    const offer = (f.settings as { offerProductId?: unknown } | undefined)?.offerProductId;
    const step = steps.find((s) => s.funnelId === f.id && s.kind === "checkout" && s.refId);
    const pick = step?.refId || (typeof offer === "string" ? offer : "") || f.assets?.productId || "";
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pick)) productOf.set(f.id, pick);
  }
  const productIds = [...new Set(productOf.values())];
  const productRows = productIds.length
    ? await tx
        .select({ id: products.id, name: products.name, provider: products.provider, status: products.status })
        .from(products)
        .where(and(eq(products.subAccountId, subAccountId), inArray(products.id, productIds)))
    : [];
  const connected = opts.gateways && productRows.length ? new Set<string>((await connectedGateways(tx, subAccountId)).map((a) => a.provider)) : null;

  const out: Record<string, string[]> = {};
  for (const f of live) {
    const problems: string[] = [];
    // Paid VSL and webinar videos no longer take Google Drive links (docs/FUNNELS.md "Videos for VSLs and webinars").
    if (isGoogleDriveLink((f.settings as { videoUrl?: string } | undefined)?.videoUrl)) problems.push("The video is a Google Drive link: replace it with a Library video, YouTube (unlisted) or Vimeo link");
    for (const s of steps) {
      if (s.funnelId !== f.id) continue;
      // A page step whose page was deleted (the step keeps no page).
      if (s.kind === "page" && !s.pageId) problems.push(`Step “${s.name}” has no page`);
      if (!s.page) continue;
      if (!s.publishedAt || !s.isLive) problems.push(`Page “${s.name}” isn't published`);
      else {
        const marks = findPlaceholders(s.bracketed ?? []);
        if (marks.length) problems.push(`Page “${s.name}” still shows placeholder text (${listPlaceholders(marks, 2)})`);
      }
    }
    const product = productRows.find((p) => p.id === productOf.get(f.id));
    if (product) {
      if (product.status !== "active") problems.push(`The checkout's product “${product.name}” is archived, so it can't be bought`);
      else if (connected && !connected.has(product.provider)) {
        const name = PAYMENT_PROVIDERS[product.provider as ProviderKey] ?? product.provider;
        problems.push(connected.size ? `The checkout uses ${name}, which isn't connected` : "No payment gateway is connected, so the checkout can't take payments");
      }
    }
    if (problems.length) out[f.id] = problems.length > HEALTH_MAX ? [...problems.slice(0, HEALTH_MAX), `and ${problems.length - HEALTH_MAX} more`] : problems;
  }
  return out;
}

/**
 * Switches the whole funnel on: publishes its pages, turns on its forms and automations, and opens
 * the linked webinar. Refuses while placeholder copy is left unless `allowPlaceholders`. Returns a warning when its
 * checkout's payment gateway isn't connected (it still goes live: the pages and forms work, payments don't yet) or its
 * webinar has no Zoom / Meet link yet (people who open the join link see a waiting message until it's added).
 */
export async function publishFunnel(tx: UserTx, subAccountId: string, funnelId: string, opts: { allowPlaceholders?: boolean } = {}): Promise<{ warning: string | null }> {
  const f = await getFunnel(tx, subAccountId, funnelId);
  if (!f) throw new UserFacingError("That funnel no longer exists.");
  try {
    if (f.webinar || f.type.includes("webinar")) {
      if (!f.settings.eventStart || Date.parse(f.settings.eventStart) <= Date.now()) throw new UserFacingError("Set a webinar date and time in the future first (funnel settings).");
    }
    if (!opts.allowPlaceholders) {
      const left = await funnelPlaceholders(tx, subAccountId, f.assets.workflowIds ?? [], f.steps.map((s) => ({ name: s.name, pageId: s.pageId })));
      if (left.length) throw new UserFacingError(`${PLACEHOLDER_LEAD} ${left.join("; ")}.`);
    }
    for (const s of f.steps) if (s.pageId) await publishPage(tx, subAccountId, s.pageId);
    for (const id of f.assets.formIds ?? []) await setFormStatus(tx, subAccountId, id, "active");
    for (const id of f.assets.workflowIds ?? []) await setWorkflowStatus(tx, subAccountId, id, "active", { allowPlaceholders: opts.allowPlaceholders });
    // The funnel's own product goes on sale with it.
    if (f.assets.productId) await tx.update(products).set({ status: "active" }).where(and(eq(products.subAccountId, subAccountId), eq(products.id, f.assets.productId)));
    // `outside` also marks webinars linked before it was kept, so their join link waits for the Zoom / Meet link.
    const outside = f.settings.room === "in_app" ? {} : { outside: f.settings.room };
    if (f.assets.webinarId) await tx.update(webinars).set({ status: "published", room: sql`${webinars.room} || ${JSON.stringify(outside)}::jsonb` }).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, f.assets.webinarId)));
    await tx.update(funnels).set({ status: "published", publishedAt: new Date() }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
    await offerLinkOnLiveDomain(tx, subAccountId, funnelId);
  } catch (error) {
    rethrow(error);
  }
  // A gateway connected since the funnel was made: its product moves to it.
  await alignFunnelProductGateways(tx, subAccountId);
  const platform = missingJoinLink(f);
  const warnings = [
    platform && `The ${platform} link isn't added yet: add it in Funnel → Settings before the webinar starts. Until then, people who open the join link see a waiting message.`,
    await funnelGatewayWarning(tx, subAccountId, f.assets.productId || f.settings.offerProductId),
  ].filter(Boolean);
  return { warning: warnings.join(" ") || null };
}

/**
 * The funnel's own checkout link (settings.offerLink, /pay/<its product>) on its live domain once its pages are live
 * there (docs/FUNNELS.md "Checkout on your domain"): the opt-in form's redirect, {{funnel.offer_link}} and the
 * offer_link custom value follow. A link someone pointed elsewhere is left alone.
 */
async function offerLinkOnLiveDomain(tx: UserTx, subAccountId: string, funnelId: string) {
  const [f] = await tx.select().from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) return;
  const settings = parseFunnelSettings(f.settings);
  const productId = settings.offerProductId;
  if (!productId || !isCheckoutLinkOf(settings.offerLink, productId)) return;
  const link = checkoutLinkOn(await funnelLiveHost(tx, funnelId), productId);
  if (!link || link === settings.offerLink) return;
  const next = { ...settings, offerLink: link };
  await tx.update(funnels).set({ settings: sql`${funnels.settings} || ${JSON.stringify({ offerLink: link })}::jsonb` }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  await syncFormRedirects(tx, funnelId, isFunnelKind(f.type) ? TEMPLATES[f.type] : undefined, next, f.assets?.forms ?? {});
  await writeCustomValues(tx, { agencyId: f.agencyId, subAccountId }, f.name, next, f.assets?.webinarId);
}

/** An active site domain of the account, for a funnel to use; else says why not. */
async function liveSiteDomain(tx: UserTx, subAccountId: string, domainId: string) {
  const [d] = await tx.select({ hostname: domains.hostname, status: domains.status, purpose: domains.purpose }).from(domains).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  if (!d) throw new UserFacingError("That domain isn't connected to this client account (add it under Domains first).");
  if (d.purpose === "portal") throw new UserFacingError(`${d.hostname} opens your member portal, so a funnel can't use it. Choose another domain.`);
  if (d.status !== "active") throw new UserFacingError(`${d.hostname} isn't live yet. Finish connecting it under Domains, then choose it here.`);
}

/**
 * The site domain a funnel's links use (docs/FUNNELS.md "A funnel's domain"); null: automatic. Its own checkout link moves
 * along. If the domain is removed or stops being active, the funnel's links are picked automatically again.
 */
export async function setFunnelDomain(tx: UserTx, subAccountId: string, funnelId: string, domainId: string | null): Promise<void> {
  const [f] = await tx.select({ domainId: funnels.domainId }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) throw new UserFacingError("No funnel with that id.");
  if (f.domainId === domainId) return;
  if (domainId) await liveSiteDomain(tx, subAccountId, domainId);
  try {
    const rows = await tx.update(funnels).set({ domainId }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
    if (!rows.length) throw new UserFacingError(ADMIN_ONLY);
    await offerLinkOnLiveDomain(tx, subAccountId, funnelId);
  } catch (error) {
    rethrow(error);
  }
}

/** Takes the funnel offline: pages unpublished, forms and automations paused. People already registered keep their webinar room link. */
export async function unpublishFunnel(tx: UserTx, subAccountId: string, funnelId: string) {
  const f = await getFunnel(tx, subAccountId, funnelId);
  if (!f) throw new UserFacingError("That funnel no longer exists.");
  try {
    for (const s of f.steps) if (s.pageId) await unpublishPage(tx, subAccountId, s.pageId);
    for (const id of f.assets.formIds ?? []) await setFormStatus(tx, subAccountId, id, "paused");
    for (const id of f.assets.workflowIds ?? []) await setWorkflowStatus(tx, subAccountId, id, "paused");
    await tx.update(funnels).set({ status: "draft" }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Renames a funnel (admins). The name must be unique in the client account (ignoring case). A linked webinar without
 * its own event title is named after the funnel, so it follows. Pages, forms and automations keep their names.
 */
export async function renameFunnel(tx: UserTx, subAccountId: string, funnelId: string, name: string): Promise<{ name: string }> {
  const next = z.string().trim().min(1, "Name the funnel.").max(80, "Use at most 80 characters.").parse(name);
  const [f] = await tx.select({ name: funnels.name, settings: funnels.settings, assets: funnels.assets }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)));
  if (!f) throw new UserFacingError("No funnel with that id.");
  if (f.name === next) return { name: next };
  const clash = await tx
    .select({ id: funnels.id })
    .from(funnels)
    .where(and(eq(funnels.subAccountId, subAccountId), sql`lower(${funnels.name}) = lower(${next})`, sql`${funnels.id} <> ${funnelId}`));
  if (clash.length) throw new UserFacingError(`Another funnel is already called "${next}".`);
  try {
    const rows = await tx.update(funnels).set({ name: next }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
    if (!rows.length) throw new UserFacingError(ADMIN_ONLY);
    const settings = f.settings as Partial<FunnelSettings> | null;
    if (f.assets?.webinarId && !settings?.eventTitle) await tx.update(webinars).set({ title: next.slice(0, 200) }).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, f.assets.webinarId)));
  } catch (error) {
    rethrow(error);
  }
  return { name: next };
}

/** What deleting funnels did to their step pages: how many went, and the titles of those kept (a step of another funnel too). */
export type FunnelPagesDeleted = { pagesDeleted: number; keptPages: string[] };

/**
 * Deletes the funnels' step pages, as Delete on All pages (GHL: deleting a funnel removes its steps). Runs after the
 * funnels themselves went, so a page that is also a step of another funnel is kept (deletePages skips funnel steps).
 */
async function deleteStepPages(tx: UserTx, subAccountId: string, pageIds: string[]): Promise<FunnelPagesDeleted> {
  const ids = [...new Set(pageIds)];
  const out: FunnelPagesDeleted = { pagesDeleted: 0, keptPages: [] };
  for (let i = 0; i < ids.length; i += 200) {
    const part = await deletePages(tx, subAccountId, ids.slice(i, i + 200));
    out.pagesDeleted += part.deleted;
    out.keptPages.push(...part.skipped);
  }
  return out;
}

async function stepPageIds(tx: UserTx, subAccountId: string, funnelIds: string[]): Promise<string[]> {
  const rows = await tx
    .select({ pageId: funnelSteps.pageId })
    .from(funnelSteps)
    .where(and(eq(funnelSteps.subAccountId, subAccountId), inArray(funnelSteps.funnelId, funnelIds)));
  return rows.flatMap((r) => (r.pageId ? [r.pageId] : []));
}

/**
 * Deletes a funnel and its step pages (live ones too: visitors get "Page not found"). With `keepPages`, only the funnel
 * goes and its pages stay in All pages. Forms, automations, the pipeline and the webinar always stay.
 */
export async function deleteFunnel(tx: UserTx, subAccountId: string, funnelId: string, opts: { keepPages?: boolean } = {}): Promise<FunnelPagesDeleted> {
  try {
    const pageIds = opts.keepPages ? [] : await stepPageIds(tx, subAccountId, [funnelId]);
    const rows = await tx.delete(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    return await deleteStepPages(tx, subAccountId, pageIds);
  } catch (error) {
    rethrow(error);
  }
}

/** Deletes the ticked funnels (the Funnels list's bulk Delete), with their step pages unless `keepPages`, as `deleteFunnel`. */
export async function deleteFunnels(tx: UserTx, subAccountId: string, funnelIds: string[], opts: { keepPages?: boolean } = {}): Promise<FunnelPagesDeleted & { funnels: number }> {
  const ids = [...new Set(funnelIds)];
  if (!ids.length) return { funnels: 0, pagesDeleted: 0, keptPages: [] };
  if (ids.length > 500) throw new UserFacingError("Delete at most 500 funnels at a time.");
  try {
    const pageIds = opts.keepPages ? [] : await stepPageIds(tx, subAccountId, ids);
    const rows = await tx.delete(funnels).where(and(eq(funnels.subAccountId, subAccountId), inArray(funnels.id, ids))).returning({ id: funnels.id });
    if (rows.length === 0) throw new UserFacingError(ADMIN_ONLY);
    return { funnels: rows.length, ...(await deleteStepPages(tx, subAccountId, pageIds)) };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Deletes an unpublished funnel. With `parts`, also what its template made: its automations, forms and pages, and its
 * own product (Paid VSL) is archived (orders keep pointing at it). The pipeline, webinar, contacts and orders stay.
 */
export async function deleteFunnelWithParts(tx: UserTx, subAccountId: string, funnelId: string, opts: { parts?: boolean } = {}) {
  const f = await getFunnel(tx, subAccountId, funnelId);
  if (!f) throw new UserFacingError("No funnel with that id.");
  if (f.status === "published") throw new UserFacingError("Unpublish the funnel first.");
  const deleted = { automations: 0, forms: 0, pages: 0, productArchived: false };
  try {
    const gone = await deleteFunnel(tx, subAccountId, funnelId, { keepPages: !opts.parts });
    if (opts.parts) {
      deleted.pages = gone.pagesDeleted;
      for (const id of f.assets.workflowIds ?? []) (await deleteWorkflow(tx, subAccountId, id), deleted.automations++);
      for (const id of f.assets.formIds ?? []) (await deleteForm(tx, subAccountId, id), deleted.forms++);
      if (f.assets.productId) {
        const rows = await tx.update(products).set({ status: "archived" }).where(and(eq(products.subAccountId, subAccountId), eq(products.id, f.assets.productId))).returning({ id: products.id });
        deleted.productArchived = rows.length > 0;
      }
    }
  } catch (error) {
    rethrow(error);
  }
  return { deleted: true, id: funnelId, removed: opts.parts ? deleted : null };
}

/** Replaces every copied id (and old page address) in a JSON value: uuids are unique, so a plain swap is safe. */
/** Swaps ids (and links to the original's pages) everywhere in a copied value. Also used by copyWebsiteToAccount. */
export function swapIds<T>(value: T, ids: Map<string, string>, paths: [RegExp, string][]): T {
  if (value === null || value === undefined) return value;
  let json = JSON.stringify(value);
  for (const [from, to] of ids) json = json.split(from).join(to);
  for (const [re, to] of paths) json = json.replace(re, to);
  return JSON.parse(json) as T;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * "Duplicate funnel" (GHL's Clone, docs/FUNNELS.md "Duplicating a funnel"): a draft copy in the same client account,
 * named "<name> (copy)", with its own pipeline (same stages), linked webinar (same room, video and interactions, its
 * time from the settings), forms (paused), pages (drafts at addresses based on the new name), automations (drafts) and
 * steps, in the same order. Ids, and links to the original's pages, are swapped everywhere in the copies (page sections,
 * popups, form redirects, automation triggers and messages). Settings and tracking come along; the checklist starts
 * again. Contacts, deals, submissions, stats and A/B tests stay with the original. All as the signed-in admin (RLS).
 */
export async function duplicateFunnel(tx: UserTx, scope: Scope, funnelId: string): Promise<{ id: string; name: string }> {
  const { id, name } = await cloneFunnel(tx, scope, funnelId, scope.subAccountId);
  return { id, name };
}

/** What `copyFunnelToAccount` left for the person to set up again in the other account. */
export type FunnelCopyGap = "product" | "calendar" | "metaDataset" | "productSteps";

/**
 * "Copy to another client account" (GHL's copy funnel to a sub-account, docs/FUNNELS.md "Copying a funnel to another
 * client account"): the same copy as Duplicate, made in another client account of the same agency where the person is
 * an admin too. It keeps the funnel's name (made unique there) and page addresses. Things that belong to the first
 * account don't come along: the offer product, booking calendar and Meta dataset in the settings are cleared and
 * checkout / upsell steps lose their product; `gaps` lists what to set again. Links to pages outside the funnel and
 * custom values stay as they were.
 */
export async function copyFunnelToAccount(tx: UserTx, scope: Scope, funnelId: string, targetSubAccountId: string): Promise<{ id: string; name: string; gaps: FunnelCopyGap[] }> {
  if (targetSubAccountId === scope.subAccountId) throw new UserFacingError("Pick another client account (Duplicate makes a copy in this one).");
  return cloneFunnel(tx, scope, funnelId, targetSubAccountId);
}

/** Client accounts of the same agency a funnel can be copied to: the person manages them and they have Funnels. */
export async function listFunnelCopyTargets(tx: UserTx, scope: Scope): Promise<{ id: string; name: string }[]> {
  return tx
    .select({ id: subAccounts.id, name: subAccounts.name })
    .from(subAccounts)
    .where(
      and(
        eq(subAccounts.agencyId, scope.agencyId),
        isNull(subAccounts.deletedAt),
        sql`${subAccounts.id} <> ${scope.subAccountId}::uuid and app.can_manage_sub_account(${subAccounts.id}) and app.has_module(${subAccounts.id}, 'funnels')`,
      ),
    )
    .orderBy(asc(subAccounts.name));
}

async function cloneFunnel(tx: UserTx, scope: Scope, funnelId: string, targetSubAccountId: string): Promise<{ id: string; name: string; gaps: FunnelCopyGap[] }> {
  const [f] = await tx.select().from(funnels).where(and(eq(funnels.subAccountId, scope.subAccountId), eq(funnels.id, funnelId)));
  if (!f) throw new UserFacingError("That funnel no longer exists.");
  const elsewhere = targetSubAccountId !== scope.subAccountId;
  const source = scope.subAccountId;
  const to: Scope = { ...scope, subAccountId: targetSubAccountId };
  try {
    if (elsewhere) {
      const [target] = await tx.select({ agencyId: subAccounts.agencyId }).from(subAccounts).where(and(eq(subAccounts.id, targetSubAccountId), isNull(subAccounts.deletedAt)));
      if (!target || target.agencyId !== scope.agencyId) throw new UserFacingError("You can only copy a funnel to another client account of the same agency.");
      const [admin] = await tx.execute<{ ok: boolean }>(sql`select app.can_manage_sub_account(${targetSubAccountId}::uuid) and app.has_module(${targetSubAccountId}::uuid, 'funnels') as ok`);
      if (!admin?.ok) throw new UserFacingError("You need to be an admin of that client account, with Funnels turned on there.");
    }
    const usage = await getAgencyUsage(tx, scope.agencyId);
    const limit = FUNNEL_LIMITS[usage.plan];
    const names = (await tx.select({ name: funnels.name }).from(funnels).where(eq(funnels.subAccountId, targetSubAccountId))).map((r) => r.name);
    if (limit !== null && names.length >= limit) throw new UserFacingError(`Your plan allows ${limit} funnels per client account. Ask your platform admin to upgrade.`);
    const name = await uniqueFunnelName(tx, targetSubAccountId, elsewhere ? f.name : copyName(f.name, names, 80));
    const gaps: FunnelCopyGap[] = [];
    const [perm] = await tx.execute<{ ok: boolean }>(sql`select app.can(${targetSubAccountId}::uuid, 'funnels.custom_code') as ok`);
    let storedSettings = f.settings;
    if (elsewhere || !perm?.ok) {
      const raw = { ...((f.settings ?? {}) as Record<string, unknown>) };
      // Head / body code needs the custom code permission where the copy goes.
      if (!perm?.ok) (delete raw.headCode, delete raw.bodyCode);
      if (elsewhere && raw.offerProductId) (gaps.push("product"), (raw.offerProductId = ""));
      if (elsewhere && raw.calendarId) (gaps.push("calendar"), (raw.calendarId = ""));
      if (elsewhere && raw.metaDatasetId) (gaps.push("metaDataset"), (raw.metaDatasetId = ""));
      storedSettings = raw;
    }
    const settings = parseFunnelSettings(storedSettings);
    const base = { agencyId: scope.agencyId, subAccountId: targetSubAccountId };
    // The Paid VSL's own product stays the original's: a copy uses it (same account) but never archives it with its parts.
    const { productId: _ownProduct, ...assets }: FunnelAssets = f.assets ?? {};
    const ids = new Map<string, string>();

    const [row] = await tx.insert(funnels).values({ ...base, name, type: f.type, settings: storedSettings, domainId: elsewhere ? null : f.domainId, createdBy: scope.userId }).returning({ id: funnels.id });
    const newId = row!.id;
    ids.set(f.id, newId);

    // Pipeline: a new one with the same stages, in order.
    if (assets.pipelineId) {
      const old = await tx.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.pipelineId, assets.pipelineId)).orderBy(asc(pipelineStages.position));
      if (old.length) {
        const pipelineId = await createPipeline(tx, base, { name, stages: old.map((s) => s.name) });
        ids.set(assets.pipelineId, pipelineId);
        const fresh = await tx.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId)).orderBy(asc(pipelineStages.position));
        old.forEach((s, i) => fresh[i] && ids.set(s.id, fresh[i]!.id));
      }
    }

    // Webinar: a new one from the settings, with the original's room, video, interactions and replay.
    if (assets.webinarId) {
      const [w] = await tx.select().from(webinars).where(eq(webinars.id, assets.webinarId));
      if (w) {
        const webinarId = await createLinkedWebinar(tx, to, name, settings);
        await tx
          .update(webinars)
          .set({ description: w.description, videoUrl: w.videoUrl, room: w.room, interactions: w.interactions, pitchAtSeconds: w.pitchAtSeconds, replayHours: w.replayHours, tags: w.tags })
          .where(eq(webinars.id, webinarId));
        ids.set(w.id, webinarId);
      }
    }

    // Forms (paused until the copy is published), renamed after the new funnel.
    const prefix = (old: string) => (elsewhere ? old : old.startsWith(`${f.name}: `) ? `${name}: ${old.slice(f.name.length + 2)}` : `${name}: ${old}`).slice(0, 120);
    const formRows = assets.formIds?.length ? await tx.select().from(forms).where(and(eq(forms.subAccountId, source), inArray(forms.id, assets.formIds))) : [];
    for (const form of formRows) {
      const id = await createForm(tx, to, prefix(form.name), { fields: form.fields as never, settings: form.settings as never });
      await setFormStatus(tx, targetSubAccountId, id, "paused");
      ids.set(form.id, id);
    }

    // Pages: drafts at addresses based on the new name ("march-class" → "march-class-copy", "march-class-copy-thank-you").
    const steps = await tx.select().from(funnelSteps).where(eq(funnelSteps.funnelId, f.id)).orderBy(asc(funnelSteps.position), asc(funnelSteps.createdAt));
    const pageIds = steps.map((s) => s.pageId).filter((id): id is string => !!id);
    const pageRows = pageIds.length ? await tx.select().from(pages).where(and(eq(pages.subAccountId, source), inArray(pages.id, pageIds))) : [];
    const firstSlug = pageRows.find((p) => p.id === steps.find((s) => s.pageId)?.pageId)?.slug;
    const newBase = slugify(elsewhere ? f.name : name).slice(0, 50) || "funnel";
    const slugs = new Map<string, string>();
    const copied: { id: string; content: unknown }[] = [];
    for (const p of pageRows) {
      const wanted = elsewhere ? p.slug : firstSlug && (p.slug === firstSlug || p.slug.startsWith(`${firstSlug}-`)) ? `${newBase}${p.slug.slice(firstSlug.length)}` : `${p.slug}-copy`;
      const slug = await uniqueSlug(tx, targetSubAccountId, wanted);
      const { headCode: _h, bodyCode: _b, ...rest } = (p.content ?? {}) as PageContent;
      const created = await createPage(tx, to, { title: prefix(p.title), slug, content: (perm?.ok ? p.content : rest) as PageContent });
      ids.set(p.id, created.id);
      slugs.set(p.slug, created.slug);
      copied.push({ id: created.id, content: perm?.ok ? p.content : rest });
    }
    // Links to the original's pages (form redirects, buttons, messages) point at the copies.
    const paths: [RegExp, string][] = [...slugs].map(([from, slug]) => [new RegExp(`/p/${escapeRe(source)}/${escapeRe(from)}(?=["?#/\\\\]|$)`, "g"), `/p/${targetSubAccountId}/${slug}`]);

    // Automations (drafts); a copy with the inbound webhook trigger gets its own key.
    const wfRows = assets.workflowIds?.length ? await tx.select().from(workflows).where(and(eq(workflows.subAccountId, source), inArray(workflows.id, assets.workflowIds))) : [];
    const wfCopies: { id: string; trigger: unknown; steps: unknown; exitOn: unknown }[] = [];
    // In a folder named after the copy.
    const copyFolder = wfRows.length ? await funnelWorkflowFolder(tx, { ...base, userId: scope.userId }, name) : null;
    for (const wf of wfRows) {
      const inbound = (wf.trigger as { type?: unknown }).type === "inbound_webhook";
      const [w] = await tx
        .insert(workflows)
        .values({ ...base, name: prefix(wf.name), status: "draft", trigger: wf.trigger, steps: wf.steps, exitOn: wf.exitOn, folderId: copyFolder, inboundKey: inbound ? newInboundKey() : null, createdBy: scope.userId })
        .returning({ id: workflows.id });
      ids.set(wf.id, w!.id);
      wfCopies.push({ id: w!.id, trigger: wf.trigger, steps: wf.steps, exitOn: wf.exitOn });
    }

    // Now every id is known: swap them in the copies.
    for (const p of copied) await tx.update(pages).set({ content: swapIds(p.content, ids, paths) as PageContent }).where(eq(pages.id, p.id));
    for (const form of formRows) await tx.update(forms).set({ settings: swapIds(form.settings, ids, paths) }).where(eq(forms.id, ids.get(form.id)!));
    for (const w of wfCopies) {
      await tx
        .update(workflows)
        .set({ trigger: swapIds(w.trigger, ids, paths) as never, steps: swapIds(w.steps, ids, paths) as never, exitOn: swapIds(w.exitOn, ids, paths) as never })
        .where(eq(workflows.id, w.id));
    }

    // Steps, in the same order. In another account, steps pointing at the first account's products lose them.
    if (elsewhere && steps.some((s) => s.refId && !ids.has(s.refId))) gaps.push("productSteps");
    let position = 0;
    for (const s of steps) {
      await tx.insert(funnelSteps).values({
        ...base,
        funnelId: newId,
        position: position++,
        key: s.key,
        name: s.name,
        kind: s.kind,
        pageId: s.pageId ? (ids.get(s.pageId) ?? null) : null,
        refId: s.refId ? (ids.get(s.refId) ?? (elsewhere ? null : s.refId)) : null,
        url: s.url ? swapIds(s.url, ids, paths) : null,
      });
    }
    await tx.update(funnels).set({ assets: swapIds(assets, ids, paths) }).where(eq(funnels.id, newId));
    await syncFunnelFormRedirects(tx, targetSubAccountId, newId);
    return { id: newId, name, gaps };
  } catch (error) {
    rethrow(error);
  }
}
