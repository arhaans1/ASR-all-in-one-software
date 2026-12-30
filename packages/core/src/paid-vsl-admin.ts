import { appointments, contacts, formSubmissions, funnels, orders, pipelineStages, products, vslWatchProgress, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getWorkflow, saveWorkflow, setWorkflowStatus } from "./automations";
import { bookingQuestionsSchema, getCalendar, setCalendarBookingQuestions } from "./calendars";
import { UserFacingError } from "./errors";
import { formatWatchDelay, funnelMergeFields, funnelSettingsSchema, parseFunnelSettings, watchDelayMinutes } from "./funnel-settings";
import { renderTemplate } from "./merge-fields";
import { pageFunnelStep } from "./page-funnel-step";
import { storedBookDelay } from "./page-book-delay";
import { isHtmlPage, VSL_BUTTON_HTML_MAX, type PageContent } from "./page-schema";
import { applySectionsToTree } from "./page-tree/walk";
import { pageFormIds } from "./funnel-steps";
import { vslUnlockNote } from "./vsl-note";
import { PAID_VSL_TAGS } from "./funnel-templates/paid-vsl";
import { getForm, saveForm } from "./forms";
import { funnelGatewayWarning, getFunnel, saveFunnelSettings, type FunnelDetail } from "./funnels";
import { emptyAutomationsReport } from "./funnel-automation-sync";
import { getPage, publishPage, savePageContent } from "./pages";
import { connectedGateways, listPaymentAccounts, PAYMENT_PROVIDERS } from "./payments";
import { gatewayTakes, PAYPAL_CURRENCIES } from "./paypal";
import type { ProviderKey } from "./payment-providers";
import { renameStage } from "./pipelines";
import type { WorkflowStep } from "./workflow-schema";

/**
 * Paid VSL call booking, managed as one thing (the MCP tools in apps/web/src/lib/mcp/tools-paid-vsl.ts, docs/FUNNELS.md
 * "Paid VSL call booking"): one overview of everything the template made, one update for its settings and content, the
 * abandoned-payment follow-up, and its leads, payments and watch progress. Everything runs as the person (RLS).
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };
type Section = Record<string, unknown> & { type?: string };

const STAGE_KEYS = ["registered", "paid", "watched", "booked"] as const;
type StageKey = (typeof STAGE_KEYS)[number];

async function loadPaidVsl(tx: UserTx, subAccountId: string, funnelId: string): Promise<NonNullable<FunnelDetail>> {
  const f = await getFunnel(tx, subAccountId, funnelId);
  if (!f) throw new UserFacingError("No funnel with that id.");
  if (f.type !== "paid_vsl_call") throw new UserFacingError("That funnel isn't a Paid VSL call booking funnel.");
  return f;
}

const stepPage = (f: NonNullable<FunnelDetail>, key: string) => f.steps.find((s) => s.key === key && s.pageId) ?? null;
const sectionsOf = (content: unknown): Section[] => {
  const s = (content as { sections?: unknown } | null)?.sections;
  return Array.isArray(s) ? (s as Section[]) : [];
};
const productIdOf = (f: NonNullable<FunnelDetail>) => f.assets.productId || f.settings.offerProductId || null;
const followupId = (f: NonNullable<FunnelDetail>) => f.assets.workflows?.registered ?? null;

/** The reminders in the abandoned-payment automation: each one's delay since registration and its messages. */
function readReminders(steps: WorkflowStep[]) {
  const out: { afterMinutes: number; emailSubject: string | null; emailBody: string | null; whatsappText: string | null }[] = [];
  let at = 0;
  let cur: (typeof out)[number] | null = null;
  for (const s of steps) {
    if (s.type === "wait") {
      at += s.amount * (s.unit === "days" ? 1440 : s.unit === "hours" ? 60 : 1);
      cur = null;
    } else if (s.type === "send_email" || s.type === "send_whatsapp") {
      if (!cur) out.push((cur = { afterMinutes: at, emailSubject: null, emailBody: null, whatsappText: null }));
      if (s.type === "send_email") Object.assign(cur, { emailSubject: s.subject, emailBody: s.body });
      else cur.whatsappText = s.body || null;
    }
  }
  return out;
}

/** A website (HTML) landing page has no hero or page pop-up to change: its own HTML says it. */
async function refuseHtmlLanding(tx: UserTx, subAccountId: string, pageId: string) {
  const page = await getPage(tx, subAccountId, pageId);
  if (page && isHtmlPage(page.content)) {
    throw new UserFacingError("The landing page is a website (HTML) page: change its copy with update_website_page, and the pop-up's header with data-asr-popup-title / data-asr-popup-price on its buttons (or the form's own pop-up header).");
  }
}

/** Everything a Paid VSL funnel is made of, in one read. */
export async function paidVslOverview(tx: UserTx, subAccountId: string, funnelId: string) {
  const f = await loadPaidVsl(tx, subAccountId, funnelId);
  const s = f.settings;
  const landing = stepPage(f, "sales");
  const watch = stepPage(f, "watch");
  const booking = stepPage(f, "booking");
  const [landingPage, watchPage, bookingPage] = await Promise.all([landing, watch, booking].map((p) => (p?.pageId ? getPage(tx, subAccountId, p.pageId) : null)));
  const formId = f.assets.forms?.registration ?? null;
  const productId = productIdOf(f);
  const wfId = followupId(f);
  const [form, product, gateways, calendar, stages, wf] = await Promise.all([
    formId ? getForm(tx, subAccountId, formId) : null,
    productId ? tx.select({ id: products.id, name: products.name, amount: products.amount, currency: products.currency, provider: products.provider, status: products.status }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))).then((r) => r[0] ?? null).catch(() => null) : null,
    listPaymentAccounts(tx, subAccountId).catch(() => []),
    s.calendarId ? getCalendar(tx, subAccountId, s.calendarId).catch(() => null) : null,
    f.assets.pipelineId ? tx.select({ id: pipelineStages.id, name: pipelineStages.name, position: pipelineStages.position }).from(pipelineStages).where(eq(pipelineStages.pipelineId, f.assets.pipelineId)).orderBy(asc(pipelineStages.position)).catch(() => []) : [],
    wfId ? getWorkflow(tx, subAccountId, wfId).catch(() => null) : null,
  ]);
  const hero = sectionsOf(landingPage?.content).find((x) => x.type === "hero") ?? null;
  const player = sectionsOf(watchPage?.content).find((x) => x.type === "vsl_watch") ?? null;
  const stageKeyById = Object.fromEntries(Object.entries(f.assets.stageIds ?? {}).map(([k, id]) => [id, k]));
  const rzp = gateways.find((g) => g.provider === "razorpay");
  const provider = (product?.provider ?? "razorpay") as ProviderKey;
  const gw = gateways.find((g) => g.provider === provider);
  return {
    id: f.id,
    name: f.name,
    status: f.status,
    settings: { price: s.price, videoUrl: s.videoUrl, bookAfterMinutes: s.bookAfterMinutes, bookAfter: formatWatchDelay(s.bookAfterMinutes), calendarId: s.calendarId || null, whatsappChannel: s.whatsappChannel, timezone: s.timezone, checkoutLink: s.offerLink || null },
    payment: {
      product: product ? { ...product, amount: product.amount / 100 } : null,
      // The gateway the checkout uses (the product's), and whether it's connected.
      gateway: { provider, name: PAYMENT_PROVIDERS[provider] ?? provider, ...(gw ? { connected: true, mode: gw.testMode ? "test" : "live", keyHint: gw.keyHint, webhook: gw.hasWebhookSecret } : { connected: false }) },
      razorpay: rzp ? { connected: true, mode: rzp.testMode ? "test" : "live", keyHint: rzp.keyHint, webhook: rzp.hasWebhookSecret } : { connected: false },
      // Set when the checkout can't take payments yet (no gateway connected, or the product's isn't): say so before going live.
      warning: product && !gw ? await funnelGatewayWarning(tx, subAccountId, productId) : null,
    },
    landing: landing
      ? landingPage && isHtmlPage(landingPage.content)
        ? // A website (HTML) page on the landing step (replace_funnel_step_page): its buttons open the pop-up form with data-asr-popup.
          { pageId: landing.pageId, slug: landing.slug, kind: "html" as const, hero: null, popup: formId ? { formId, wired: pageFormIds(landingPage.content).includes(formId.toLowerCase()) } : null }
        : { pageId: landing.pageId, slug: landing.slug, kind: "sections" as const, hero: hero ? { heading: hero.heading ?? null, subheading: hero.subheading ?? null, ctaLabel: hero.ctaLabel ?? null } : null, popup: landingPage?.content.popup ?? null }
      : null,
    form: form ? { id: form.id, status: form.status, fields: form.fields.map((x) => ({ id: x.id, kind: x.kind, label: x.label, required: x.required })), submitLabel: form.settings.submitLabel, successMessage: form.settings.successMessage } : null,
    watch: watch
      ? {
          pageId: watch.pageId,
          slug: watch.slug,
          player: player
            ? {
                heading: player.heading ?? null,
                subheading: player.subheading ?? null,
                videoUrl: player.videoUrl ?? null,
                // The funnel's "Book your call" setting is the one that applies (settings.bookAfterMinutes); a value left on
                // the section from before is ignored on a funnel's watch page.
                unlockMinutes: player.unlockMinutes ?? null,
                effectiveUnlockMinutes: s.bookAfterMinutes,
                unlockSource: "funnel setting (settings.bookAfterMinutes)",
                ctaLabel: player.ctaLabel ?? null,
                ctaHref: player.ctaHref ?? null,
                unlockTag: player.unlockTag ?? null,
                lockedText: player.lockedText ?? null,
                // The line under the video until the button appears: null is the default line, "" hides it.
                unlockNote: player.unlockNote ?? null,
                unlockNoteShown: vslUnlockNote(player.unlockNote as string | null | undefined, "{time}"),
                // Your own button once the video unlocks (docs/FUNNELS.md "Your own Book button"): null is the default
                // button; without {href} it can't link to the booking page, so the default button shows instead.
                unlockButtonHtml: (player.unlockButtonHtml as string | null | undefined) || null,
                unlockButtonShown: player.unlockButtonHtml && /\{\s*href\s*\}/i.test(String(player.unlockButtonHtml)) ? "custom" : "default",
              }
            : null,
        }
      : null,
    booking: { pageId: booking?.pageId ?? null, slug: booking?.slug ?? null, calendar: calendar ? { id: calendar.id, name: calendar.name, questions: calendar.bookingQuestions ?? [] } : null },
    pipeline: f.pipeline ? { id: f.pipeline.id, name: f.pipeline.name, stages: stages.map((x) => ({ id: x.id, key: stageKeyById[x.id] ?? null, name: x.name })) } : null,
    followup: wf ? { workflowId: wf.id, status: wf.status, reminders: readReminders(wf.steps) } : null,
    automations: f.workflows,
    tags: PAID_VSL_TAGS,
    checklist: f.checklist.map((c) => ({ key: c.key, item: c.label, done: c.done })),
  };
}

const text = (max: number) => z.string().trim().max(max);
const nullableText = (max: number) => text(max).nullable();

export const paidVslUpdateInput = z
  .object({
    price: text(40).min(1).optional(),
    // The checkout's gateway (the funnel's product); it must be connected.
    gateway: z.enum(Object.keys(PAYMENT_PROVIDERS) as [ProviderKey, ...ProviderKey[]]).optional(),
    // Not the settings schema's fields themselves: those have defaults, so a key left out would come back as "" / "qr"
    // and wipe the saved value.
    videoUrl: funnelSettingsSchema.shape.videoUrl.unwrap().optional(),
    bookAfterMinutes: watchDelayMinutes.optional(),
    calendarId: z.uuid().nullable().optional(),
    whatsappChannel: funnelSettingsSchema.shape.whatsappChannel.unwrap().optional(),
    landing: z.object({ heading: text(200).min(1).optional(), subheading: nullableText(600).optional(), ctaLabel: text(80).min(1).optional() }).optional(),
    popup: z.object({ heading: nullableText(200).optional(), subheading: nullableText(500).optional(), submitLabel: text(60).min(1).optional(), successMessage: text(1000).optional() }).optional(),
    player: z
      .object({
        heading: text(200).min(1).optional(),
        subheading: nullableText(500).optional(),
        videoUrl: text(1000).min(1).nullable().optional(),
        unlockMinutes: watchDelayMinutes.nullable().optional(),
        ctaLabel: text(60).min(1).optional(),
        unlockTag: nullableText(50).optional(),
        lockedText: nullableText(300).optional(),
        // The line under the video until the button appears ({time}: the time left); null: the default line, "": hidden.
        unlockNote: nullableText(200).optional(),
        // Your own button HTML/CSS once the video unlocks ({href}: the buyer's booking link); null or "": the default button.
        unlockButtonHtml: z
          .string()
          .max(VSL_BUTTON_HTML_MAX)
          .nullable()
          .optional()
          .transform((v) => (v === undefined ? undefined : v?.trim() ? v : null)),
      })
      .optional(),
    qualifyingQuestions: bookingQuestionsSchema.optional(),
    stageNames: z.object(Object.fromEntries(STAGE_KEYS.map((k) => [k, text(60).min(1).optional()])) as Record<StageKey, z.ZodOptional<z.ZodString>>).optional(),
  })
  .strict();

/** Rewrites one page's draft (and its live copy when the funnel is published). */
async function editSections(tx: UserTx, subAccountId: string, pageId: string, live: boolean, fn: (content: Record<string, unknown>) => Record<string, unknown>) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("One of the funnel's pages no longer exists.");
  const { headCode: _h, bodyCode: _b, ...content } = page.content as Record<string, unknown>;
  await savePageContent(tx, subAccountId, pageId, fn(content));
  if (live) await publishPage(tx, subAccountId, pageId);
}

const patch = (s: Section, changes: Record<string, unknown>) => ({ ...s, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) });

/**
 * Changes a Paid VSL funnel: settings (price → the product's amount, the checkout's gateway, video link, minutes before the button, calendar,
 * WhatsApp channel), the landing page's hero, the pop-up form's header and button, the watch page's player, the
 * calendar's qualifying questions and the pipeline's stage names. Only what's passed changes. Page edits go live at once
 * when the funnel is published (its pages are republished), otherwise they wait for publish.
 */
export async function updatePaidVsl(tx: UserTx, scope: Scope, funnelId: string, raw: z.input<typeof paidVslUpdateInput>, opts: { confirmAutomationChanges?: boolean } = {}) {
  const input = paidVslUpdateInput.parse(raw);
  const sub = scope.subAccountId;
  const f = await loadPaidVsl(tx, sub, funnelId);
  const live = f.status === "published";
  const changed: string[] = [];

  const settings: Record<string, unknown> = {};
  // The player's unlock minutes are the funnel's "Book your call" setting (one source of truth).
  if (input.player?.unlockMinutes != null && input.bookAfterMinutes === undefined) settings.bookAfterMinutes = input.player.unlockMinutes;
  if (input.price !== undefined) settings.price = input.price;
  if (input.videoUrl !== undefined) settings.videoUrl = input.videoUrl;
  if (input.bookAfterMinutes !== undefined) settings.bookAfterMinutes = input.bookAfterMinutes;
  if (input.calendarId !== undefined) settings.calendarId = input.calendarId ?? "";
  if (input.whatsappChannel !== undefined) settings.whatsappChannel = input.whatsappChannel;
  let automations = emptyAutomationsReport();
  if (Object.keys(settings).length) {
    // A new calendar or WhatsApp channel only changes where the automations point at it; their edits stay.
    automations = (await saveFunnelSettings(tx, scope, funnelId, { ...f.settings, ...settings }, opts)).automations;
    changed.push("settings");
  }

  if (input.gateway !== undefined) {
    const productId = productIdOf(f);
    if (!productId) throw new UserFacingError("The funnel has no product of its own to change.");
    const accounts = await connectedGateways(tx, sub);
    if (!accounts.some((a) => a.provider === input.gateway)) throw new UserFacingError(`Connect ${PAYMENT_PROVIDERS[input.gateway]} first (Payments → Connect, or connect_payment_gateway).`);
    const [priced] = await tx.select({ currency: products.currency }).from(products).where(and(eq(products.subAccountId, sub), eq(products.id, productId)));
    if (priced && !gatewayTakes(input.gateway, priced.currency)) throw new UserFacingError(`PayPal can't take ${priced.currency}. Pick another gateway, or sell a product priced in ${PAYPAL_CURRENCIES.join(", ")}.`);
    const rows = await tx.update(products).set({ provider: input.gateway }).where(and(eq(products.subAccountId, sub), eq(products.id, productId))).returning({ id: products.id });
    if (!rows.length) throw new UserFacingError("The funnel's product no longer exists.");
    changed.push("gateway");
  }

  if (input.landing && Object.keys(input.landing).length) {
    const pageId = stepPage(f, "sales")?.pageId;
    if (!pageId) throw new UserFacingError("The funnel's landing page no longer exists.");
    await refuseHtmlLanding(tx, sub, pageId);
    await editSections(tx, sub, pageId, live, (c) => {
      let done = false;
      const sections = sectionsOf(c).map((s) => {
        if (done || s.type !== "hero") return s;
        done = true;
        return patch(s, input.landing!);
      });
      if (!done) throw new UserFacingError("The landing page has no hero section to change; edit it with update_section.");
      return { ...c, sections };
    });
    changed.push("landing");
  }

  const pop = input.popup;
  if (pop && (pop.heading !== undefined || pop.subheading !== undefined)) {
    const pageId = stepPage(f, "sales")?.pageId;
    if (!pageId) throw new UserFacingError("The funnel's landing page no longer exists.");
    await refuseHtmlLanding(tx, sub, pageId);
    await editSections(tx, sub, pageId, live, (c) => {
      const was = c.popup as { formId?: string } | null | undefined;
      if (!was?.formId) throw new UserFacingError("The landing page's pop-up form was removed; set it again with set_page_popup.");
      return { ...c, popup: patch(was as Section, { heading: pop.heading, subheading: pop.subheading }) };
    });
    changed.push("popup");
  }
  if (pop && (pop.submitLabel !== undefined || pop.successMessage !== undefined)) {
    const formId = f.assets.forms?.registration;
    const form = formId ? await getForm(tx, sub, formId) : null;
    if (!form) throw new UserFacingError("The funnel's registration form no longer exists.");
    await saveForm(tx, sub, form.id, { name: form.name, fields: form.fields, settings: { ...form.settings, ...(pop.submitLabel !== undefined ? { submitLabel: pop.submitLabel } : {}), ...(pop.successMessage !== undefined ? { successMessage: pop.successMessage } : {}) } });
    changed.push("form");
  }

  if (input.player && Object.keys(input.player).length) {
    const pageId = stepPage(f, "watch")?.pageId;
    if (!pageId) throw new UserFacingError("The funnel's watch page no longer exists.");
    // unlockMinutes went into the funnel settings above; the section's own value is cleared so nothing disagrees.
    const { unlockMinutes: _unlock, ...p } = input.player;
    await editSections(tx, sub, pageId, live, (c) => {
      let done = false;
      const sections = sectionsOf(c).map((s) => {
        if (done || s.type !== "vsl_watch") return s;
        done = true;
        // null video link: back to the funnel's setting.
        return patch(s, { ...p, unlockMinutes: null, ...(p.videoUrl !== undefined ? { videoUrl: p.videoUrl === null ? "{{funnel.video_url}}" : p.videoUrl } : {}) });
      });
      if (!done) throw new UserFacingError("The watch page has no locked video section; add one with update_page.");
      return { ...c, sections };
    });
    changed.push("player");
  }

  if (input.qualifyingQuestions) {
    const calendarId = input.calendarId ?? (input.calendarId === null ? null : f.settings.calendarId || null);
    if (!calendarId) throw new UserFacingError("Pick the booking calendar first (calendar_id), then add its qualifying questions.");
    if (!(await getCalendar(tx, sub, calendarId))) throw new UserFacingError("No calendar with that id in this account.");
    await setCalendarBookingQuestions(tx, sub, calendarId, input.qualifyingQuestions);
    changed.push("questions");
  }

  if (input.stageNames) {
    for (const k of STAGE_KEYS) {
      const name = input.stageNames[k];
      const id = f.assets.stageIds?.[k];
      if (name === undefined) continue;
      if (!id) throw new UserFacingError(`The funnel's ${k} stage no longer exists.`);
      await renameStage(tx, sub, id, name);
    }
    changed.push("stages");
  }
  return { changed, live, automations };
}

export const followupInput = z
  .object({
    enabled: z.boolean().optional(),
    reminders: z
      .array(
        z.object({
          afterMinutes: z.number().int().min(1).max(60 * 24 * 30),
          emailSubject: text(200).min(1).optional(),
          emailBody: text(5000).min(1).optional(),
          whatsappText: text(1000).min(1).optional(),
        }),
      )
      .min(1)
      .max(8)
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    v.reminders?.forEach((r, i) => {
      if (!r.emailBody && !r.whatsappText) ctx.addIssue({ code: "custom", path: ["reminders", i], message: "Each reminder needs an email (subject + body) or a WhatsApp message" });
      if (r.emailBody && !r.emailSubject) ctx.addIssue({ code: "custom", path: ["reminders", i], message: "An email reminder needs a subject" });
      if (i > 0 && r.afterMinutes <= v.reminders![i - 1]!.afterMinutes) ctx.addIssue({ code: "custom", path: ["reminders", i], message: "Reminders must be in order: each one later than the one before" });
    });
  });

/** One wait in whole days, hours or minutes where it fits (a wait step holds at most 365); else days, hours and minutes in turn. */
function waits(id: string, minutes: number): WorkflowStep[] {
  if (minutes % 1440 === 0) return [{ id, type: "wait", amount: minutes / 1440, unit: "days" }];
  if (minutes % 60 === 0 && minutes / 60 <= 365) return [{ id, type: "wait", amount: minutes / 60, unit: "hours" }];
  if (minutes <= 365) return [{ id, type: "wait", amount: minutes, unit: "minutes" }];
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return [
    ...(d ? [{ id: `${id}-d`, type: "wait" as const, amount: d, unit: "days" as const }] : []),
    ...(h ? [{ id: `${id}-h`, type: "wait" as const, amount: h, unit: "hours" as const }] : []),
    ...(m ? [{ id: `${id}-m`, type: "wait" as const, amount: m, unit: "minutes" as const }] : []),
  ];
}

/** Writes the reminders as waits (since registration) and messages, after the automation's first tag/stage steps. */
export function followupSteps(lead: WorkflowStep[], reminders: NonNullable<z.output<typeof followupInput>["reminders"]>, whatsappChannel: string): WorkflowStep[] {
  const steps = [...lead];
  let at = 0;
  reminders.forEach((r, i) => {
    const gap = r.afterMinutes - at;
    at = r.afterMinutes;
    const n = i + 1;
    steps.push(...waits(`w1-wait-${n}`, gap));
    if (r.emailBody) steps.push({ id: `w1-email-${n}`, type: "send_email", subject: r.emailSubject!, body: r.emailBody });
    if (r.whatsappText && whatsappChannel === "qr") steps.push({ id: `w1-wa-${n}`, type: "send_whatsapp", channel: "qr", body: r.whatsappText, template: "", language: "en", params: [], header: "", urlButtons: [], qrFrom: "auto" });
  });
  return steps;
}

/**
 * The abandoned-payment follow-up (people who filled in the pop-up form but didn't pay; it stops when they pay):
 * replaces its reminders and/or turns it on or off. Turning it on needs the funnel published (publishing turns it on).
 * Changing the funnel's product, calendar or WhatsApp channel only re-points its automations (their edits stay).
 */
export async function setPaidVslFollowup(tx: UserTx, subAccountId: string, funnelId: string, raw: z.input<typeof followupInput>) {
  const input = followupInput.parse(raw);
  if (input.enabled === undefined && !input.reminders) throw new UserFacingError("Pass reminders, enabled, or both.");
  const f = await loadPaidVsl(tx, subAccountId, funnelId);
  const id = followupId(f);
  const wf = id ? await getWorkflow(tx, subAccountId, id) : null;
  if (!wf) throw new UserFacingError("The funnel's abandoned-payment automation no longer exists.");
  if (input.reminders) {
    const first = wf.steps.findIndex((s) => s.type === "wait" || s.type === "send_email" || s.type === "send_whatsapp");
    const lead = first === -1 ? wf.steps : wf.steps.slice(0, first);
    await saveWorkflow(tx, subAccountId, wf.id, { name: wf.name, trigger: wf.trigger, exitOn: wf.exitOn, steps: followupSteps(lead, input.reminders, f.settings.whatsappChannel) });
  }
  if (input.enabled === true) {
    if (f.status !== "published") throw new UserFacingError("Publish the funnel first: publishing turns its automations on.");
    await setWorkflowStatus(tx, subAccountId, wf.id, "active");
  } else if (input.enabled === false) await setWorkflowStatus(tx, subAccountId, wf.id, "paused");
  const next = (await getWorkflow(tx, subAccountId, wf.id))!;
  return { workflowId: next.id, status: next.status, reminders: readReminders(next.steps) };
}

const page = z.object({ limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0) });

type Lead = {
  contactId: string;
  name: string;
  email: string | null;
  phone: string | null;
  stage: StageKey;
  registeredAt: string | null;
  paid: { orderId: string; amount: number; currency: string; paidAt: string | null } | null;
  watch: { watchedSeconds: number; positionSeconds: number; unlockedAt: string | null; lastWatchedAt: string } | null;
  booked: { appointmentId: string; startsAt: string; status: string } | null;
};

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * The funnel's leads: everyone who filled in its pop-up form or bought its product, newest first, each with where they
 * got to (registered → paid → watched → booked), their payment, how much of the video they watched and their booking.
 */
export async function paidVslLeads(tx: UserTx, subAccountId: string, funnelId: string, opts: z.input<typeof page> & { stage?: StageKey } = {}) {
  const { limit, offset } = page.parse(opts);
  const f = await loadPaidVsl(tx, subAccountId, funnelId);
  const formIds = [...(f.assets.formIds ?? []), ...(f.assets.linkedFormIds ?? [])];
  const productId = productIdOf(f);
  const watchPageId = stepPage(f, "watch")?.pageId ?? null;
  const [subs, paid] = await Promise.all([
    formIds.length
      ? tx
          .select({ contactId: formSubmissions.contactId, at: sql<Date>`min(${formSubmissions.createdAt})` })
          .from(formSubmissions)
          .where(and(eq(formSubmissions.subAccountId, subAccountId), inArray(formSubmissions.formId, formIds), isNotNull(formSubmissions.contactId)))
          .groupBy(formSubmissions.contactId)
      : [],
    productId
      ? tx
          .select({ id: orders.id, contactId: orders.contactId, amount: orders.amount, currency: orders.currency, paidAt: orders.paidAt, createdAt: orders.createdAt })
          .from(orders)
          .where(and(eq(orders.subAccountId, subAccountId), eq(orders.productId, productId), eq(orders.status, "paid"), isNotNull(orders.contactId)))
          .orderBy(desc(orders.createdAt))
      : [],
  ]);
  const registered = new Map(subs.map((r) => [r.contactId!, new Date(r.at)]));
  const paidBy = new Map<string, (typeof paid)[number]>();
  for (const o of paid) if (!paidBy.has(o.contactId!)) paidBy.set(o.contactId!, o);
  const ids = [...new Set([...registered.keys(), ...paidBy.keys()])];
  if (!ids.length) return { total: 0, leads: [] as Lead[] };
  const [people, watch, booked] = await Promise.all([
    tx.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone, createdAt: contacts.createdAt }).from(contacts).where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, ids))),
    watchPageId ? tx.select().from(vslWatchProgress).where(and(eq(vslWatchProgress.subAccountId, subAccountId), eq(vslWatchProgress.pageId, watchPageId), inArray(vslWatchProgress.contactId, ids))) : [],
    f.settings.calendarId
      ? tx
          .select({ id: appointments.id, contactId: appointments.contactId, startsAt: appointments.startsAt, status: appointments.status })
          .from(appointments)
          .where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.calendarId, f.settings.calendarId), inArray(appointments.contactId, ids)))
          .orderBy(desc(appointments.startsAt))
      : [],
  ]);
  const watchBy = new Map(watch.map((w) => [w.contactId, w]));
  const bookedBy = new Map<string, (typeof booked)[number]>();
  for (const b of booked) if (b.contactId && !bookedBy.has(b.contactId) && b.status !== "cancelled") bookedBy.set(b.contactId, b);
  const all: Lead[] = people.map((c) => {
    const o = paidBy.get(c.id);
    const w = watchBy.get(c.id);
    const b = bookedBy.get(c.id);
    const stage: StageKey = b ? "booked" : w?.unlockedAt ? "watched" : o ? "paid" : "registered";
    return {
      contactId: c.id,
      name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || c.phone || "Unnamed",
      email: c.email,
      phone: c.phone,
      stage,
      registeredAt: iso(registered.get(c.id) ?? null),
      paid: o ? { orderId: o.id, amount: o.amount / 100, currency: o.currency, paidAt: iso(o.paidAt ?? o.createdAt) } : null,
      watch: w ? { watchedSeconds: w.watchedSeconds, positionSeconds: w.positionSeconds, unlockedAt: iso(w.unlockedAt), lastWatchedAt: iso(w.lastBeatAt)! } : null,
      booked: b ? { appointmentId: b.id, startsAt: iso(b.startsAt)!, status: b.status } : null,
    };
  });
  const when = (l: Lead) => l.registeredAt ?? l.paid?.paidAt ?? "";
  const list = all.filter((l) => !opts.stage || l.stage === opts.stage).sort((a, b) => when(b).localeCompare(when(a)));
  const counts = Object.fromEntries(STAGE_KEYS.map((k) => [k, all.filter((l) => l.stage === k).length])) as Record<StageKey, number>;
  return { total: list.length, counts, leads: list.slice(offset, offset + limit) };
}

/** The funnel's orders (its own product), newest first; amounts in rupees. */
export async function paidVslPayments(tx: UserTx, subAccountId: string, funnelId: string, opts: z.input<typeof page> & { status?: string } = {}) {
  const { limit, offset } = page.parse(opts);
  const f = await loadPaidVsl(tx, subAccountId, funnelId);
  const productId = productIdOf(f);
  if (!productId) return { productId: null, totalPaid: 0, payments: [] };
  const where = and(eq(orders.subAccountId, subAccountId), eq(orders.productId, productId), opts.status ? eq(orders.status, opts.status) : undefined);
  const [rows, [sum]] = await Promise.all([
    tx
      .select({ id: orders.id, contactId: orders.contactId, status: orders.status, amount: orders.amount, refunded: orders.refundedAmount, currency: orders.currency, provider: orders.provider, providerPaymentId: orders.providerPaymentId, customer: orders.customer, createdAt: orders.createdAt, paidAt: orders.paidAt })
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt))
      .limit(limit)
      .offset(offset),
    tx.select({ n: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'paid')::int`, total: sql<number>`coalesce(sum(${orders.amount} - ${orders.refundedAmount}) FILTER (WHERE ${orders.status} = 'paid'), 0)::int` }).from(orders).where(and(eq(orders.subAccountId, subAccountId), eq(orders.productId, productId))),
  ]);
  return {
    productId,
    paidCount: sum?.n ?? 0,
    totalPaid: (sum?.total ?? 0) / 100,
    payments: rows.map((o) => ({ orderId: o.id, contactId: o.contactId, status: o.status, amount: o.amount / 100, refunded: o.refunded / 100, currency: o.currency, provider: o.provider, paymentId: o.providerPaymentId, customer: o.customer, createdAt: iso(o.createdAt), paidAt: iso(o.paidAt) })),
  };
}

/** How far people got in the video: watched seconds (counted only while it played in view), position and unlock time. */
export async function paidVslWatchProgress(tx: UserTx, subAccountId: string, funnelId: string, opts: z.input<typeof page> & { contactId?: string } = {}) {
  const { limit, offset } = page.parse(opts);
  const f = await loadPaidVsl(tx, subAccountId, funnelId);
  const pageId = stepPage(f, "watch")?.pageId ?? null;
  if (!pageId) return { unlockMinutes: f.settings.bookAfterMinutes, watchers: [] };
  const rows = await tx
    .select({ contactId: vslWatchProgress.contactId, watched: vslWatchProgress.watchedSeconds, position: vslWatchProgress.positionSeconds, unlockedAt: vslWatchProgress.unlockedAt, last: vslWatchProgress.lastBeatAt, started: vslWatchProgress.createdAt, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
    .from(vslWatchProgress)
    .innerJoin(contacts, eq(contacts.id, vslWatchProgress.contactId))
    .where(and(eq(vslWatchProgress.subAccountId, subAccountId), eq(vslWatchProgress.pageId, pageId), opts.contactId ? eq(vslWatchProgress.contactId, opts.contactId) : undefined))
    .orderBy(desc(vslWatchProgress.lastBeatAt))
    .limit(limit)
    .offset(offset);
  return {
    pageId,
    unlockMinutes: f.settings.bookAfterMinutes,
    watchers: rows.map((r) => ({ contactId: r.contactId, name: [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email || "Unnamed", watchedSeconds: r.watched, positionSeconds: r.position, unlocked: r.unlockedAt !== null, unlockedAt: iso(r.unlockedAt), startedAt: iso(r.started), lastWatchedAt: iso(r.last) })),
  };
}

/**
 * The owner's preview of a Paid VSL watch page (the signed-in draft preview, read with their own session so RLS
 * applies): the section's video link filled from the funnel's settings and the unlock time, so the locked player and
 * "Book your call" can be tried without paying. Nothing is saved: the player counts locally. Null: no watch section.
 */
export async function vslWatchPreview(tx: UserTx, subAccountId: string, pageId: string, content: PageContent): Promise<{ content: PageContent; unlockSeconds: number } | null> {
  if (!content.sections.some((s) => s.type === "vsl_watch")) return null;
  const step = await pageFunnelStep(tx, subAccountId, pageId);
  const [f] = step ? await tx.select({ name: funnels.name, settings: funnels.settings }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, step.funnelId))) : [];
  return vslPreviewOf(content, f ?? null);
}

/**
 * The watch page preview from the page and the funnel it's a step of (null: not in a funnel): used by the signed-in
 * preview and by signed preview links (docs/FUNNELS.md "Preview links").
 */
export function vslPreviewOf(content: PageContent, f: { name: string; settings: unknown } | null): { content: PageContent; unlockSeconds: number } | null {
  const at = content.sections.findIndex((s) => s.type === "vsl_watch");
  const section = content.sections[at];
  if (!section || section.type !== "vsl_watch") return null;
  const settings = parseFunnelSettings((f?.settings ?? {}) as Record<string, unknown>);
  const videoUrl = section.videoUrl.includes("{{") ? renderTemplate(section.videoUrl, { funnel: f ? funnelMergeFields(f.name, settings) : {} }) : section.videoUrl;
  // On a funnel's watch page the funnel's setting applies; the section's own value only outside a funnel.
  const minutes = (f ? storedBookDelay(f.settings) : null) ?? (typeof section.unlockMinutes === "number" ? section.unlockMinutes : settings.bookAfterMinutes);
  const sections = content.sections.map((s, i) => (i === at ? { ...section, videoUrl } : s));
  return {
    // The tree too: previews draw a page's tree, as the builder does (docs/FUNNELS.md "Same as the builder").
    content: { ...content, sections, ...(content.root ? { root: applySectionsToTree(content.root, sections) } : {}) },
    unlockSeconds: Math.min(36000, Math.max(0, Math.round(minutes * 60))),
  };
}
