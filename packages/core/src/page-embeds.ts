import { funnels, funnelSteps, pages, products, type UserTx } from "@asr/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createCalendar, getCalendar, listCalendars, updateCalendar } from "./calendars";
import { UserFacingError } from "./errors";
import { checkNewFormSpec, createFormFromSpec, type FormSpecField, type FormSpecSettings } from "./form-spec";
import { getForm, saveForm } from "./forms";
import { firstNextStep } from "./funnel-next-step";
import { funnelMergeFields, parseFunnelSettings } from "./funnel-settings";
import { addFormToFunnel, syncFunnelFormRedirects } from "./funnels";
import { MAIN_POPUP_ID, newPopupId, popupIdSchema, pagePopups, popupHref, withPagePopups, type PagePopupEntry, type PagePopupInput } from "./page-popups";
import { popupIdFromHref, popupKind, type PopupKind } from "./page-popup-links";
import { blankSection, isHtmlPage, type PageContent, type StoredSection } from "./page-schema";
import { getPage, savePageContent } from "./pages";
import { updateNodeProps } from "./page-tree/ops";
import type { PageNode } from "./page-tree/types";
import { walkTree } from "./page-tree/walk";
import { createProduct, CURRENCIES, getProduct, connectedGateways, setOrderBump, setProductOffers } from "./payments";
import { gatewayTakes } from "./paypal";
import { PROVIDER_KEYS, type ProviderKey } from "./payment-provider-base";
import { listCustomFields } from "./custom-fields";
import { appOrigin } from "./trigger-links";
import { pageShowsCalendar } from "./page-calendar";

/**
 * Forms, pop-ups, calendars and order forms made and placed without leaving the page builder (docs/FUNNELS.md
 * "Create in place"): the editor's drawers, "Build with AI" and the MCP tools (create_form_from_spec, embed_form,
 * set_page_popups, create_calendar_quick, embed_calendar, embed_order_form) all call these. Each runs as the signed-in
 * person (RLS); the records are the normal ones (listed under Forms, Calendars and Payments).
 *
 * After a form is sent, people go to the funnel's next step by default (`submitAction` "next_step"): the form is added
 * to the page's funnel, so it follows the steps when they're reordered (syncFunnelFormRedirects), like template forms.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string; timezone?: string };

// ── After a form is sent ──────────────────────────────────────────────────────────────────────────────────────────

export const submitActionSchema = z.discriminatedUnion("type", [
  /** The page's next funnel step (the default on a funnel page). */
  z.object({ type: z.literal("next_step") }),
  /** Stay on the page and show a message. */
  z.object({ type: z.literal("message"), message: z.string().trim().max(1000).optional() }),
  /** Go to a link (a full https:// link). */
  z.object({ type: z.literal("redirect"), url: z.string().trim().max(500) }),
]);
export type SubmitAction = z.infer<typeof submitActionSchema>;

export type PageFunnelPlace = {
  funnelId: string;
  funnelName: string;
  stepName: string;
  /** The next step's full link (null: none can take a visitor yet). */
  nextUrl: string | null;
  nextStepName: string | null;
  /** The page shows a booking calendar (page-calendar.ts): its calendar, not its forms, takes people to the next step. */
  hasCalendar: boolean;
  /** The funnel's page steps, for "Go to step" buttons (full links; null for a page without an address). */
  steps: { name: string; pageId: string | null; url: string | null; current: boolean }[];
};

/** The funnel a page is a step of (a page is in one funnel at most), with the step after it. Read through RLS. */
export async function pageFunnelPlace(tx: UserTx, subAccountId: string, pageId: string): Promise<PageFunnelPlace | null> {
  const [own] = await tx
    .select({ funnelId: funnelSteps.funnelId })
    .from(funnelSteps)
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.pageId, pageId)))
    .limit(1);
  if (!own) return null;
  const [f] = await tx.select({ id: funnels.id, name: funnels.name, status: funnels.status, settings: funnels.settings }).from(funnels).where(eq(funnels.id, own.funnelId));
  if (!f) return null;
  const steps = await tx
    .select({ key: funnelSteps.key, name: funnelSteps.name, kind: funnelSteps.kind, url: funnelSteps.url, pageId: funnelSteps.pageId, slug: pages.slug, publishedAt: pages.publishedAt })
    .from(funnelSteps)
    .leftJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(eq(funnelSteps.funnelId, f.id))
    .orderBy(asc(funnelSteps.position), asc(funnelSteps.createdAt));
  const origin = appOrigin();
  const at = steps.findIndex((s) => s.pageId === pageId);
  const [page] = await tx.select({ content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  const merge = funnelMergeFields(f.name, parseFunnelSettings(f.settings), null, null);
  const after = steps.slice(at + 1);
  const nextUrl = firstNextStep(
    after.map((s) => ({ key: s.key, kind: s.kind, url: s.url, slug: f.status !== "published" || s.publishedAt ? s.slug : null })),
    { origin, subAccountId, merge },
  );
  const pageUrl = (slug: string | null) => (slug && origin ? `${origin}/p/${subAccountId}/${slug}` : null);
  const nextStep = nextUrl ? after.find((s) => (s.kind === "page" ? pageUrl(s.slug) === nextUrl : true)) : null;
  return {
    funnelId: f.id,
    funnelName: f.name,
    stepName: steps[at]?.name ?? "",
    nextUrl,
    nextStepName: nextStep?.name ?? null,
    hasCalendar: pageShowsCalendar(page?.content),
    steps: steps.filter((s) => s.kind === "page").map((s) => ({ name: s.name, pageId: s.pageId, url: pageUrl(s.slug), current: s.pageId === pageId })),
  };
}

/**
 * Makes a form follow the funnel: listed with the funnel's forms and kept pointing at the step after the page that
 * shows it (reordering steps re-points it). Admins only; for anyone else the redirect stays as set at creation.
 */
async function followFunnel(tx: UserTx, subAccountId: string, funnelId: string, formId: string) {
  try {
    await addFormToFunnel(tx, subAccountId, funnelId, formId, { wire: false });
    const [f] = await tx.select({ assets: funnels.assets }).from(funnels).where(eq(funnels.id, funnelId));
    const assets = { ...(f?.assets ?? {}) };
    if (Object.values(assets.forms ?? {}).includes(formId)) return true;
    assets.forms = { ...(assets.forms ?? {}), [`page_form_${formId.slice(0, 8)}`]: formId };
    const rows = await tx.update(funnels).set({ assets }).where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId))).returning({ id: funnels.id });
    return rows.length > 0;
  } catch (error) {
    if (error instanceof UserFacingError) return false;
    throw error;
  }
}

/** The form settings for an after-submit choice on a page (the next step's link when there is one). */
async function submitSettings(tx: UserTx, subAccountId: string, action: SubmitAction, pageId: string | null): Promise<{ settings: FormSpecSettings; place: PageFunnelPlace | null; note: string | null }> {
  const place = pageId ? await pageFunnelPlace(tx, subAccountId, pageId) : null;
  if (action.type === "redirect") return { settings: { redirectUrl: action.url }, place, note: null };
  if (action.type === "message") return { settings: { redirectUrl: null, ...(action.message ? { successMessage: action.message } : {}) }, place, note: null };
  if (!place) return { settings: { redirectUrl: null }, place, note: "This page isn't a funnel step, so the form shows its thank-you message after it's sent." };
  if (!place.nextUrl) return { settings: { redirectUrl: null }, place, note: `"${place.stepName}" is the last step of "${place.funnelName}" that can take people, so the form shows its thank-you message for now. Add or publish a next step and it will go there.` };
  // A booking step: the form only saves their details and the calendar takes them on once they've booked.
  if (place.hasCalendar) return { settings: { redirectUrl: null }, place, note: `"${place.stepName}" has a booking calendar, so the form shows its thank-you message and the calendar takes people to "${place.nextStepName ?? "the next step"}" once they've booked.` };
  return { settings: { redirectUrl: place.nextUrl }, place, note: null };
}

// ── Forms ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const quickFormInput = z.object({
  name: z.string().trim().min(1, "Name the form").max(120),
  fields: z.array(z.unknown()).min(1, "Add at least one field").max(60),
  /** The rest of the form's settings (button text, tags, theme…), as create_form takes them. */
  settings: z.record(z.string(), z.unknown()).optional(),
  submitAction: submitActionSchema.optional(),
  /** The page it's for: decides "next step" (and the form is then added to the page's funnel). */
  pageId: z.uuid().nullable().optional(),
});
export type QuickFormInput = z.input<typeof quickFormInput>;

/**
 * Creates a form from a short description (fields by kind and label; docs/FORMS.md) for a page: the after-submit
 * choice defaults to the page's next funnel step. Returns the form, where it sends people and anything to know.
 */
export async function createFormForPage(tx: UserTx, scope: Scope, raw: QuickFormInput) {
  const input = quickFormInput.parse(raw);
  const pageId = input.pageId ?? null;
  const action = input.submitAction ?? { type: pageId ? "next_step" : "message" };
  const { settings: after, place, note } = await submitSettings(tx, scope.subAccountId, action as SubmitAction, pageId);
  const form = await createFormFromSpec(tx, scope, { name: input.name, fields: input.fields as FormSpecField[], settings: { ...(input.settings as FormSpecSettings | undefined), ...after } });
  const follows = action.type === "next_step" && place ? await followFunnel(tx, scope.subAccountId, place.funnelId, form.id) : false;
  return { form, redirectUrl: form.settings.redirectUrl, nextStep: action.type === "next_step" ? (place?.nextStepName ?? null) : null, followsFunnel: follows, funnelId: place?.funnelId ?? null, note };
}

/** Checks a described form without saving it (the drawer's live errors). */
export async function checkFormForPage(tx: UserTx, subAccountId: string, input: { name: string; fields: FormSpecField[]; settings?: FormSpecSettings }) {
  return checkNewFormSpec(input, await listCustomFields(tx, subAccountId));
}

/** Changes where a form sends people (the drawer on a page, set again). */
export async function setFormSubmitAction(tx: UserTx, scope: Scope, formId: string, action: SubmitAction, pageId: string | null) {
  const form = await getForm(tx, scope.subAccountId, formId);
  if (!form) throw new UserFacingError("No form with that id.");
  const { settings, place, note } = await submitSettings(tx, scope.subAccountId, submitActionSchema.parse(action), pageId);
  await saveForm(tx, scope.subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, redirectUrl: settings.redirectUrl ?? null, ...(settings.successMessage ? { successMessage: settings.successMessage } : {}) } });
  if (action.type === "next_step" && place) await followFunnel(tx, scope.subAccountId, place.funnelId, formId);
  return { redirectUrl: settings.redirectUrl ?? null, note };
}

// ── Pages: where things go ──────────────────────────────────────────────────────────────────────────────────────────

/** Where a new section goes: at an index, after a section, or (default) at the end, above the footer. */
export const placementInput = z.object({
  position: z.number().int().min(0).max(100).optional(),
  afterSectionId: z.string().max(64).optional(),
});
export type Placement = z.infer<typeof placementInput>;

async function sectionPage(tx: UserTx, subAccountId: string, pageId: string) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("No page with that id in this account.");
  if (isHtmlPage(page.content)) throw new UserFacingError('This is a website (HTML) page: put <div data-asr-embed="<form id>"> or data-asr-popup="<form id>" in its HTML instead (update_website_page).');
  return page;
}

function insertAt(sections: StoredSection[], section: StoredSection, where: Placement): StoredSection[] {
  const list = [...sections];
  let i: number;
  if (where.afterSectionId) {
    const at = list.findIndex((s) => s.id === where.afterSectionId);
    if (at < 0) throw new UserFacingError("There's no section with that id on the page.");
    i = at + 1;
  } else if (where.position !== undefined) i = Math.min(where.position, list.length);
  else i = list.length > 0 && list[list.length - 1]!.type === "footer" ? list.length - 1 : list.length;
  list.splice(i, 0, section);
  return list;
}

const newSectionId = () => randomUUID().slice(0, 8);

/** Saves a page's draft, keeping its own tracking code (savePageContent keeps it when it isn't sent). */
async function saveDraft(tx: UserTx, subAccountId: string, pageId: string, content: PageContent) {
  const { headCode: _h, bodyCode: _b, ...rest } = content;
  await savePageContent(tx, subAccountId, pageId, rest);
}

/** The buttons of a section, as paths to their links ("ctaHref", "plans.1.ctaHref"). */
export function sectionButtonPaths(section: StoredSection): { path: string; label: string }[] {
  const s = section as unknown as Record<string, unknown>;
  const out: { path: string; label: string }[] = [];
  if (typeof s.ctaHref === "string") out.push({ path: "ctaHref", label: String(s.ctaLabel ?? "Button") });
  if (typeof s.secondaryCtaHref === "string" || s.secondaryCtaLabel) out.push({ path: "secondaryCtaHref", label: String(s.secondaryCtaLabel ?? "Second button") });
  if (Array.isArray(s.plans)) s.plans.forEach((p: { name?: string; ctaLabel?: string }, i: number) => out.push({ path: `plans.${i}.ctaHref`, label: `${p.ctaLabel ?? "Button"} (${p.name ?? `plan ${i + 1}`})` }));
  return out;
}

function setPath(section: StoredSection, path: string, value: string): StoredSection {
  const [head, index, key] = path.split(".");
  const s = section as unknown as Record<string, unknown>;
  if (!index) return { ...s, [head!]: value } as unknown as StoredSection;
  const list = Array.isArray(s[head!]) ? [...(s[head!] as Record<string, unknown>[])] : [];
  const i = Number(index);
  if (!list[i]) throw new UserFacingError(`There's no ${head} ${i + 1} in that section.`);
  list[i] = { ...list[i], [key!]: value };
  return { ...s, [head!]: list } as unknown as StoredSection;
}

export const buttonTargetsInput = z.union([
  z.literal("all"),
  z.array(z.object({ sectionId: z.string().min(1).max(64), path: z.string().max(40).optional() })).max(40),
]);
export type ButtonTargets = z.infer<typeof buttonTargetsInput>;

type Wired = { sectionId: string; path: string; label: string };

/** A section button's current link ("" when it has none). */
function pathValue(section: StoredSection, path: string): string {
  const [head, index, key] = path.split(".");
  const s = section as unknown as Record<string, unknown>;
  const v = index ? (s[head!] as Record<string, unknown>[] | undefined)?.[Number(index)]?.[key!] : s[head!];
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Points buttons at a link: "all" (the page's buttons, except the menu's and second buttons, that `free` allows: by
 * default every one), or given sections (their first button, or `path`; always, whatever they link to now).
 */
export function wireButtons(
  sections: StoredSection[],
  targets: ButtonTargets,
  href: string,
  free: (current: string) => boolean = () => true,
): { sections: StoredSection[]; wired: Wired[]; skipped: Wired[] } {
  const wired: Wired[] = [];
  const skipped: Wired[] = [];
  const next = sections.map((s) => {
    const paths = sectionButtonPaths(s);
    let chosen: { path: string; label: string }[];
    if (targets === "all") {
      chosen = [];
      if (s.type !== "header" && s.type !== "footer")
        for (const p of paths.filter((x) => x.path !== "secondaryCtaHref")) {
          if (free(pathValue(s, p.path))) chosen.push(p);
          else skipped.push({ sectionId: s.id, ...p });
        }
    } else
      chosen = targets.filter((t) => t.sectionId === s.id).map((t) => {
        const p = paths.find((x) => x.path === (t.path ?? paths[0]?.path));
        if (!p) throw new UserFacingError(`The ${s.type} section has no ${t.path ?? "button"}.`);
        return p;
      });
    let out = s;
    for (const p of chosen) {
      out = setPath(out, p.path, href);
      wired.push({ sectionId: s.id, path: p.path, label: p.label });
    }
    return out;
  });
  if (targets !== "all") for (const t of targets) if (!sections.some((s) => s.id === t.sectionId)) throw new UserFacingError(`There's no section with the id "${t.sectionId}" on the page.`);
  return { sections: next, wired, skipped };
}

/**
 * Whether "all" may take over a button that links to `current` for the pop-up at `href`: one with no link ("" or "#"),
 * one already opening it, or one opening a pop-up the page doesn't have. Buttons that go somewhere else (a page, a
 * section, another pop-up, a checkout) are left alone; name them in `buttons` to take them over.
 */
export function freeButton(content: PageContent, href: string): (current: string) => boolean {
  const ids = new Set(pagePopups(content).map((p) => p.id));
  return (current) => {
    const v = current.trim();
    if (!v || v === "#" || v === href) return true;
    const id = popupIdFromHref(v);
    return id !== null && !ids.has(id);
  };
}

/**
 * Points buttons at a link on any page: on a page tree (content v2), targets that are button elements get the link
 * (`props.href`), and "all" includes every free button element; the rest go to the sections (blocks) as in
 * `wireButtons`, which a v2 save folds back into the tree. "all" only takes over free buttons (`freeButton`).
 */
export function wirePageButtons(content: PageContent, targets: ButtonTargets, href: string): { content: PageContent; wired: Wired[]; skipped: Wired[] } {
  const free = freeButton(content, href);
  const root = content.root;
  if (!root?.length) {
    const r = wireButtons(content.sections, targets, href, free);
    return { content: { ...content, sections: r.sections }, wired: r.wired, skipped: r.skipped };
  }
  const buttons: PageNode[] = [];
  walkTree(root, (n) => {
    if (n.type === "button") buttons.push(n);
  });
  const isButton = (id: string) => buttons.some((b) => b.id === id);
  const label = (b: PageNode) => String(b.props.label ?? "Button");
  const current = (b: PageNode) => (typeof b.props.href === "string" ? b.props.href : "");
  const chosen = targets === "all" ? buttons.filter((b) => free(current(b))) : buttons.filter((b) => targets.some((t) => t.sectionId === b.id));
  const skipped: Wired[] = targets === "all" ? buttons.filter((b) => !free(current(b))).map((b) => ({ sectionId: b.id, path: "href", label: label(b) })) : [];
  let nextRoot = root;
  const wired: Wired[] = [];
  for (const b of chosen) {
    nextRoot = updateNodeProps(nextRoot, b.id, { href });
    wired.push({ sectionId: b.id, path: "href", label: label(b) });
  }
  const rest = targets === "all" ? "all" : targets.filter((t) => !isButton(t.sectionId));
  const r = rest === "all" || rest.length ? wireButtons(content.sections, rest, href, free) : { sections: content.sections, wired: [], skipped: [] };
  return { content: { ...content, root: nextRoot, sections: r.sections }, wired: [...wired, ...r.wired], skipped: [...skipped, ...r.skipped] };
}

// ── A button's "When clicked" ───────────────────────────────────────────────────────────────────────────────────────

/** What a button does when clicked, as the builder's "When clicked" shows it. */
export type ButtonAction =
  | { type: "none" }
  | { type: "popup"; popupId: string; popupName: string | null; popupKind: PopupKind | null; onPage: boolean }
  | { type: "scroll"; to: string }
  | { type: "step"; stepName: string; pageId: string | null }
  | { type: "link"; url: string };

type StepChoice = { name: string; pageId: string | null; url: string | null; current: boolean };

/** Reads a button's link the way the builder's "When clicked" does (click-action-field.tsx). */
export function describeButtonHref(href: string, popups: PagePopupEntry[], steps: StepChoice[]): ButtonAction {
  const v = href.trim();
  if (!v || v === "#") return { type: "none" };
  const popupId = popupIdFromHref(v);
  if (popupId) {
    const p = popups.find((x) => x.id === popupId);
    return { type: "popup", popupId, popupName: p?.name ?? null, popupKind: p ? popupKind(p) : null, onPage: Boolean(p) };
  }
  const step = steps.find((s) => s.url && s.url === v);
  if (step) return { type: "step", stepName: step.name, pageId: step.pageId };
  if (v.startsWith("#")) return { type: "scroll", to: v.slice(1) };
  return { type: "link", url: v };
}

export type PageButton = { sectionId: string; path: string; label: string; where: string; href: string; action: ButtonAction };

/**
 * Every button on a section page (the draft) and what it does: section buttons (call to action, hero, pricing plans,
 * the menu's button…) as section id + path, and on a page tree its button elements as node id + "href".
 */
export async function listPageButtons(tx: UserTx, subAccountId: string, pageId: string): Promise<PageButton[]> {
  const page = await sectionPage(tx, subAccountId, pageId);
  const popups = pagePopups(page.content);
  const steps = (await pageFunnelPlace(tx, subAccountId, pageId))?.steps ?? [];
  const out: PageButton[] = [];
  const add = (sectionId: string, path: string, label: string, where: string, href: string) => out.push({ sectionId, path, label, where, href, action: describeButtonHref(href, popups, steps) });
  if (page.content.root?.length)
    walkTree(page.content.root, (n) => {
      if (n.type === "button") add(n.id, "href", String(n.props.label ?? "Button"), "button element", typeof n.props.href === "string" ? n.props.href : "");
    });
  for (const s of page.content.sections) for (const b of sectionButtonPaths(s)) add(s.id, b.path, b.label, `${s.type} section`, pathValue(s, b.path));
  return out;
}

/** Section types "Scroll to" can go to: the first of that type, or "contact" (the last section). */
const scrollTargets = (content: PageContent) => [...new Set([...content.sections.map((s) => s.type as string), "contact"])];

export const buttonActionInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("popup"), popupId: z.string().max(30).optional() }),
  z.object({ type: z.literal("scroll"), to: z.string().min(1).max(40) }),
  z.object({ type: z.literal("step"), step: z.string().min(1).max(200) }),
  z.object({ type: z.literal("link"), url: z.string().trim().min(1).max(2000) }),
  z.object({ type: z.literal("none") }),
]);
export type ButtonActionInput = z.infer<typeof buttonActionInput>;

export const setButtonActionInput = z.object({
  pageId: z.uuid(),
  buttons: z.array(z.object({ sectionId: z.string().min(1).max(64), path: z.string().max(40).optional() })).min(1).max(40),
  action: buttonActionInput,
});

/**
 * Sets what buttons do when clicked (the builder's "When clicked"), on the page's draft: open one of the page's
 * pop-ups, scroll to a section of the page, go to a step of the page's funnel (by name, page id, or "next"), go to a
 * link, or nothing. Only the named buttons change.
 */
export async function setButtonAction(tx: UserTx, subAccountId: string, raw: z.input<typeof setButtonActionInput>) {
  const input = setButtonActionInput.parse(raw);
  const page = await sectionPage(tx, subAccountId, input.pageId);
  const a = input.action;
  let href: string;
  if (a.type === "popup") {
    const id = a.popupId ?? MAIN_POPUP_ID;
    const popups = pagePopups(page.content);
    if (!popups.some((p) => p.id === id))
      throw new UserFacingError(popups.length ? `This page has no pop-up "${id}". Its pop-ups: ${popups.map((p) => `${p.id}${p.name ? ` (${p.name})` : ""}`).join(", ")}.` : "This page has no pop-ups yet: add one first (embed_form or set_page_popups).");
    href = popupHref(id);
  } else if (a.type === "scroll") {
    const to = a.to.replace(/^#/, "").toLowerCase();
    const targets = scrollTargets(page.content);
    if (!targets.includes(to)) throw new UserFacingError(`There's no ${to} section on this page to scroll to. It can scroll to: ${targets.join(", ")}.`);
    href = `#${to}`;
  } else if (a.type === "step") {
    const place = await pageFunnelPlace(tx, subAccountId, input.pageId);
    if (!place) throw new UserFacingError("This page isn't a step of a funnel. Use a link instead.");
    if (a.step.toLowerCase() === "next") {
      if (!place.nextUrl) throw new UserFacingError("This page is the funnel's last step (or the next step isn't published yet).");
      href = place.nextUrl;
    } else {
      const want = a.step.trim().toLowerCase();
      const step = place.steps.find((s) => s.pageId === a.step || s.name.trim().toLowerCase() === want);
      if (!step) throw new UserFacingError(`The funnel has no page step "${a.step}". Its steps: ${place.steps.map((s) => s.name).join(", ")}.`);
      if (step.current) throw new UserFacingError("That's this page itself.");
      if (!step.url) throw new UserFacingError(`The step "${step.name}" has no page address yet.`);
      href = step.url;
    }
  } else if (a.type === "link") {
    if (!/^(https?:\/\/[^\s]+|\/[^\s]*|tel:[+\d\s()-]+|mailto:[^\s]+)$/i.test(a.url)) throw new UserFacingError("The link must be a full https:// address, a /path on the same site, tel: or mailto:.");
    href = a.url;
  } else href = "";
  const r = wirePageButtons(page.content, input.buttons, href);
  await saveDraft(tx, subAccountId, input.pageId, r.content);
  const popups = pagePopups(r.content);
  const place = a.type === "step" ? await pageFunnelPlace(tx, subAccountId, input.pageId) : null;
  return { href, action: describeButtonHref(href, popups, place?.steps ?? []), buttons: r.wired };
}

// ── Pop-ups ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A page's pop-ups (the old single one first, as "main"). */
/**
 * A section page's pop-ups (the draft) with the link that opens each, what it shows (`kind`), and whether it can open
 * on the live page: `opens` false with `problem` when its form, calendar or product can't be found (deleted, or not
 * visible to this person), its product isn't active, or a message pop-up has no text. `note`: a paused calendar.
 */
export async function listPagePopups(tx: UserTx, subAccountId: string, pageId: string) {
  const page = await sectionPage(tx, subAccountId, pageId);
  return Promise.all(
    pagePopups(page.content).map(async (p) => {
      const kind = popupKind(p);
      let problem: string | null = null;
      let note: string | null = null;
      if (kind === "form") {
        if (!(await getForm(tx, subAccountId, p.formId!))) problem = "Its form can't be found (deleted, or not visible to you): choose another form or remove the pop-up.";
      } else if (kind === "calendar") {
        const cal = await getCalendar(tx, subAccountId, p.calendarId!);
        if (!cal) problem = "Its calendar can't be found (deleted, or not visible to you): choose another calendar or remove the pop-up.";
        else if (cal.status === "paused") note = "Its calendar is paused: visitors can't book until it's turned back on.";
      } else if (kind === "order_form") {
        const product = await getProduct(tx, subAccountId, p.productId!);
        if (!product) problem = "Its product can't be found (deleted, or not visible to you): choose another product or remove the pop-up.";
        else if (product.status !== "active") problem = "Its product is archived: the pop-up won't open until it's active again.";
      } else if (!p.message?.heading && !p.message?.body) problem = "It has no heading or text.";
      return { ...p, href: popupHref(p.id), kind, opens: !problem, ...(problem ? { problem } : {}), ...(note ? { note } : {}) };
    }),
  );
}

/** The account's products for the page editor's order forms and "Buy now" pop-ups, newest first, archived ones marked. */
export async function embedProductChoices(tx: UserTx, subAccountId: string): Promise<{ id: string; name: string; archived?: boolean }[]> {
  const rows = await tx.select({ id: products.id, name: products.name, status: products.status }).from(products).where(eq(products.subAccountId, subAccountId)).orderBy(desc(products.createdAt));
  return rows.map((p) => ({ id: p.id, name: p.name, ...(p.status === "active" ? {} : { archived: true }) }));
}

/** How a pop-up's form did over the last `days` days (docs/FUNNELS.md "Pop-ups"): the form's numbers everywhere it shows. */
export type PopupFormNumbers = { views: number; visitors: number; submissions: number };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Times shown, people who saw it and submissions for each form, over the last `days` days in the account's time zone,
 * in one query (the Pop-ups panel and list_page_popups). Views come from the forms' beacon (a pop-up's form only loads
 * once it opens, so a view is an opening); submissions are the real ones. Read as the signed-in person (RLS: without the
 * Funnels module everything is zero). Ids that aren't uuids are left out.
 */
export async function popupFormNumbers(tx: UserTx, subAccountId: string, formIds: string[], days = 30): Promise<Record<string, PopupFormNumbers>> {
  const ids = [...new Set(formIds.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))].slice(0, 20);
  if (!ids.length) return {};
  const span = Math.min(365, Math.max(1, Math.round(days)));
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const rows = await tx.execute<{ form_id: string; views: unknown; visitors: unknown; submissions: unknown }>(sql`
    with w as materialized (
      select ((now() at time zone ${tz})::date - (${span}::int - 1)) as first_day,
        ((((now() at time zone ${tz})::date - (${span}::int - 1))::timestamp) at time zone ${tz}) as since),
    ids as (select unnest(array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]) as form_id)
    select ids.form_id::text as form_id,
      (select coalesce(sum(x.views), 0) from public.form_visits x
        where x.sub_account_id = ${subAccountId} and x.form_id = ids.form_id and x.day >= (select first_day from w)) as views,
      (select count(distinct x.visitor_id) from public.form_visits x
        where x.sub_account_id = ${subAccountId} and x.form_id = ids.form_id and x.day >= (select first_day from w)) as visitors,
      (select count(*) from public.form_submissions x
        where x.sub_account_id = ${subAccountId} and x.form_id = ids.form_id and x.created_at >= (select since from w)) as submissions
    from ids`);
  return Object.fromEntries(rows.map((r) => [r.form_id, { views: Number(r.views ?? 0), visitors: Number(r.visitors ?? 0), submissions: Number(r.submissions ?? 0) }]));
}

/**
 * How one pop-up did on this page over the last `days` days (docs/FUNNELS.md "Pop-up numbers"), from the page's
 * tracker: times it opened, people it opened for, and people who sent its form or booked in it (order form and
 * message pop-ups: none; a sale shows under Payments).
 */
export type PagePopupNumbers = { opens: number; visitors: number; conversions: number };

/**
 * Each pop-up's numbers on a page, by pop-up id (only pop-ups that opened at least once). Read as the signed-in person
 * (RLS: without the Funnels module there are none).
 */
export async function pagePopupNumbers(tx: UserTx, subAccountId: string, pageId: string, days = 30): Promise<Record<string, PagePopupNumbers>> {
  if (!UUID_RE.test(pageId)) return {};
  const span = Math.min(365, Math.max(1, Math.round(days)));
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const rows = await tx.execute<{ popup_id: string; opens: unknown; visitors: unknown; conversions: unknown }>(sql`
    select x.popup_id, coalesce(sum(x.opens), 0) as opens, count(distinct x.visitor_id) as visitors,
      count(distinct x.visitor_id) filter (where x.converted) as conversions
    from public.page_popup_visits x
    where x.sub_account_id = ${subAccountId} and x.page_id = ${pageId}
      and x.day >= ((now() at time zone ${tz})::date - (${span}::int - 1))
    group by x.popup_id`);
  return Object.fromEntries(rows.map((r) => [r.popup_id, { opens: Number(r.opens ?? 0), visitors: Number(r.visitors ?? 0), conversions: Number(r.conversions ?? 0) }]));
}

export const POPUP_EVENTS = ["open", "convert"] as const;
export type PopupBeaconEvent = (typeof POPUP_EVENTS)[number];
type ServiceRunner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** One event from a published page's tracker (withService, after the signed page token was checked). */
export async function recordPopupEvent(run: ServiceRunner, pageId: string, popupId: string, visitorId: string, event: PopupBeaconEvent): Promise<void> {
  if (!UUID_RE.test(pageId) || !UUID_RE.test(visitorId) || !popupIdSchema.safeParse(popupId).success || !POPUP_EVENTS.includes(event)) return;
  await run((tx) => tx.execute(sql`select app.record_popup_event(${pageId}::uuid, ${popupId}, ${visitorId.toLowerCase()}::uuid, ${event})`));
}

/** Removes pop-up numbers older than 100 days, a batch at a time (the jobs tick, withService). */
export async function prunePopupVisits(run: ServiceRunner, limit = 5000): Promise<number> {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.page_popup_visits_prune(${limit}::int) as n`));
  return Number(r?.n ?? 0);
}

/**
 * Replaces a page's pop-ups (ids kept; new ones get one). Checks each form is the account's. The main pop-up (the one
 * "#popup" buttons open, the page's old single pop-up) stays when it's left out of the list, unless `removeMain`.
 */
export async function setPagePopups(
  tx: UserTx,
  subAccountId: string,
  pageId: string,
  list: (Omit<PagePopupInput, "id"> & { id?: string })[],
  opts: { removeMain?: boolean } = {},
) {
  const page = await sectionPage(tx, subAccountId, pageId);
  const main = pagePopups(page.content).find((p) => p.id === MAIN_POPUP_ID);
  const keepMain = main && !opts.removeMain && !list.some((p) => p.id === MAIN_POPUP_ID) ? [main] : [];
  const withIds = [...keepMain, ...list.map((p) => ({ ...p, id: p.id ?? newPopupId() }))];
  for (const p of withIds) {
    if (p.formId && !(await getForm(tx, subAccountId, p.formId))) throw new UserFacingError(`"${p.name}": no form with that id in this account.`);
    if (p.calendarId && !(await getCalendar(tx, subAccountId, p.calendarId))) throw new UserFacingError(`"${p.name}": no calendar with that id in this account.`);
    if (p.productId && !(await getProduct(tx, subAccountId, p.productId))) throw new UserFacingError(`"${p.name}": no product with that id in this account.`);
  }
  const content = withPagePopups(page.content, withIds);
  await saveDraft(tx, subAccountId, pageId, content);
  return pagePopups(content).map((p) => ({ ...p, href: popupHref(p.id) }));
}

// ── Embedding a form ────────────────────────────────────────────────────────────────────────────────────────────────

export const embedFormInput = z.object({
  pageId: z.uuid(),
  formId: z.uuid(),
  /** inline: a form section on the page; popup: a pop-up; cta: a pop-up that the page's buttons open. */
  mode: z.enum(["inline", "popup", "cta"]),
  /** inline: the form section to use (else a new one is added at `placement`). */
  sectionId: z.string().max(64).optional(),
  placement: placementInput.optional(),
  heading: z.string().trim().max(200).nullable().optional(),
  subheading: z.string().trim().max(500).nullable().optional(),
  /** popup / cta: the pop-up's name, header and when it opens by itself (see page-popups.ts). */
  popup: z.record(z.string(), z.unknown()).optional(),
  /** popup / cta: which pop-up to update (else the one already showing this form, else a new one). */
  popupId: z.string().max(30).optional(),
  /** cta: the buttons that open it ("all" by default). */
  buttons: buttonTargetsInput.optional(),
});
export type EmbedFormInput = z.input<typeof embedFormInput>;

/**
 * Puts a form on a page: inline (a form section), as a pop-up, or as a pop-up the page's buttons open ("cta").
 * Idempotent: a form already on the page in that way is updated, not added twice (`changed` says which, `updated` is
 * true for an update; `changes` lists what was done in words). "cta" with buttons "all" only takes over free buttons (`freeButton`); the others come
 * back in `skippedButtons`. On a funnel page the form is added to the funnel and sends people to the next step, unless
 * it already has its own redirect.
 */
export async function embedForm(tx: UserTx, scope: Scope, raw: EmbedFormInput) {
  const input = embedFormInput.parse(raw);
  const sub = scope.subAccountId;
  const page = await sectionPage(tx, sub, input.pageId);
  const form = await getForm(tx, sub, input.formId);
  if (!form) throw new UserFacingError("No form with that id in this account.");
  let content: PageContent = page.content;
  const changes: string[] = [];
  let created = false;
  let skipped: Wired[] = [];
  let sectionId: string | null = null;
  let popup: (PagePopupEntry & { href: string }) | null = null;
  let wired: { sectionId: string; path: string; label: string }[] = [];

  if (input.mode === "inline") {
    const existing = input.sectionId
      ? content.sections.find((s) => s.id === input.sectionId)
      : content.sections.find((s) => s.type === "form" && s.formId === form.id);
    if (input.sectionId && (!existing || existing.type !== "form")) throw new UserFacingError("That section isn't a form section.");
    if (existing && existing.type === "form") {
      sectionId = existing.id;
      const next = { ...existing, formId: form.id, ...(input.heading !== undefined ? { heading: input.heading } : {}), ...(input.subheading !== undefined ? { subheading: input.subheading } : {}) } as StoredSection;
      content = { ...content, sections: content.sections.map((s) => (s.id === existing.id ? next : s)) };
      changes.push(`form section ${existing.id} shows "${form.name}"`);
    } else {
      const blank = blankSection("form") as Extract<StoredSection, { type: "form" }>;
      sectionId = newSectionId();
      const section = { ...blank, id: sectionId, formId: form.id, ...(input.heading !== undefined ? { heading: input.heading ?? "" } : {}), ...(input.subheading !== undefined ? { subheading: input.subheading } : {}) } as StoredSection;
      content = { ...content, sections: insertAt(content.sections, section, input.placement ?? {}) };
      created = true;
      changes.push(`added a form section (${sectionId}) with "${form.name}"`);
    }
  } else {
    const list = pagePopups(content);
    const current = (input.popupId ? list.find((p) => p.id === input.popupId) : list.find((p) => p.formId === form.id)) ?? null;
    if (input.popupId && !current) throw new UserFacingError("There's no pop-up with that id on the page (list_page_popups).");
    // The page's first pop-up is "main", which plain "#popup" buttons (and the funnel templates) open.
    const id = current?.id ?? (list.some((p) => p.id === MAIN_POPUP_ID) ? newPopupId() : MAIN_POPUP_ID);
    const given = (input.popup ?? {}) as Partial<PagePopupInput>;
    const entry: PagePopupInput = {
      ...(current ?? { name: form.name.slice(0, 80), heading: input.heading ?? null, subheading: input.subheading ?? null }),
      ...given,
      id,
      formId: form.id,
      ...(input.heading !== undefined ? { heading: input.heading } : {}),
      ...(input.subheading !== undefined ? { subheading: input.subheading } : {}),
    } as PagePopupInput;
    const nextList = current ? list.map((p) => (p.id === id ? (entry as PagePopupEntry) : p)) : [...list, entry as PagePopupEntry];
    content = withPagePopups(content, nextList);
    popup = { ...(pagePopups(content).find((p) => p.id === id) as PagePopupEntry), href: popupHref(id) };
    created = !current;
    changes.push(current ? `updated the pop-up "${popup.name}"` : `added the pop-up "${popup.name}" (${popup.href})`);
    if (input.mode === "cta") {
      const result = wirePageButtons(content, input.buttons ?? "all", popup.href);
      content = result.content;
      wired = result.wired;
      skipped = result.skipped;
      const one = (n: number, singular: string, plural: string) => (n === 1 ? singular : plural);
      changes.push(wired.length ? `${wired.length} ${one(wired.length, "button opens", "buttons open")} it` : "no free buttons were found to open it");
      if (skipped.length)
        changes.push(
          `left ${skipped.length} ${one(skipped.length, "button that already goes", "buttons that already go")} somewhere else: ${skipped.map((b) => `"${b.label}"`).join(", ")} (name ${one(skipped.length, "it", "them")} in buttons to take ${one(skipped.length, "it", "them")} over)`,
        );
    }
  }
  await saveDraft(tx, sub, input.pageId, content);

  // On a funnel page: the form goes to the next step (unless it has its own redirect already).
  const place = await pageFunnelPlace(tx, sub, input.pageId);
  let followsFunnel = false;
  if (place && !form.settings.redirectUrl) {
    followsFunnel = await followFunnel(tx, sub, place.funnelId, form.id);
    if (followsFunnel) await syncFunnelFormRedirects(tx, sub, place.funnelId);
  }
  const after = await getForm(tx, sub, form.id);
  const changed: "created" | "updated" = created ? "created" : "updated";
  return { pageId: input.pageId, formId: form.id, mode: input.mode, sectionId, popup, buttons: wired, skippedButtons: skipped, changed, updated: !created, changes, redirectUrl: after?.settings.redirectUrl ?? null, funnel: place ? { id: place.funnelId, name: place.funnelName, nextStep: place.nextStepName } : null, followsFunnel };
}

// ── Calendars ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const quickCalendarInput = z.object({
  name: z.string().trim().min(1, "Name the calendar").max(120),
  durationMinutes: z.number().int().min(5).max(480).default(30),
  description: z.string().trim().max(1000).nullable().optional(),
  location: z.string().trim().max(500).nullable().optional(),
  confirmationMessage: z.string().trim().max(1000).nullable().optional(),
  meetingLink: z.enum(["none", "google_meet", "zoom"]).optional(),
  /** Open hours per weekday (else the usual Monday to Friday hours). */
  weeklyHours: z.record(z.string(), z.array(z.object({ start: z.string(), end: z.string() }))).optional(),
  timezone: z.string().optional(),
  /** Reuse a calendar with the same name instead of making a second one. */
  reuse: z.boolean().default(true),
});
export type QuickCalendarInput = z.input<typeof quickCalendarInput>;

/**
 * A booking calendar in one step (name, length, hours, confirmation), owned by the person making it. On a funnel page
 * a booking goes on to the next step by itself (docs/CALENDARS.md "Booking calendar in a funnel").
 */
export async function createCalendarQuick(tx: UserTx, scope: Scope, raw: QuickCalendarInput) {
  const input = quickCalendarInput.parse(raw);
  const sub = scope.subAccountId;
  const existing = input.reuse ? (await listCalendars(tx, sub)).find((c) => c.name.trim().toLowerCase() === input.name.toLowerCase()) : undefined;
  const id = existing?.id ?? (await createCalendar(tx, { ...scope, timezone: input.timezone ?? scope.timezone }, input.name));
  const c = await getCalendar(tx, sub, id);
  if (!c) throw new UserFacingError("The calendar couldn't be read back.");
  await updateCalendar(tx, sub, id, {
    name: c.name,
    description: input.description !== undefined ? input.description : c.description,
    durationMinutes: input.durationMinutes,
    slotIntervalMinutes: existing ? c.slotIntervalMinutes : input.durationMinutes,
    bufferMinutes: c.bufferMinutes,
    minNoticeMinutes: c.minNoticeMinutes,
    maxDaysAhead: c.maxDaysAhead,
    timezone: input.timezone ?? c.timezone,
    weeklyHours: (input.weeklyHours as typeof c.weeklyHours | undefined) ?? c.weeklyHours,
    blockedDates: c.blockedDates,
    location: input.location !== undefined ? input.location : c.location,
    confirmationMessage: input.confirmationMessage !== undefined ? input.confirmationMessage : c.confirmationMessage,
    tags: c.tags,
    blockedTags: c.blockedTags,
    meetingLink: input.meetingLink ?? c.meetingLink,
  });
  return { calendarId: id, name: c.name, created: !existing, bookingUrl: `/book/${id}` };
}

export const embedCalendarInput = z.object({
  pageId: z.uuid(),
  calendarId: z.uuid(),
  sectionId: z.string().max(64).optional(),
  placement: placementInput.optional(),
  heading: z.string().trim().max(200).nullable().optional(),
  subheading: z.string().trim().max(500).nullable().optional(),
  /** inline (default): a booking section; popup: a "Book a call" pop-up; cta: a pop-up the page's buttons open. */
  mode: z.enum(["inline", "popup", "cta"]).optional(),
  /** popup / cta: the pop-up's name, header and when it opens by itself (see page-popups.ts). */
  popup: z.record(z.string(), z.unknown()).optional(),
  /** popup / cta: which pop-up to update (else the one already showing this calendar, else a new one). */
  popupId: z.string().max(30).optional(),
  /** cta: the buttons that open it ("all" by default: free buttons only, as for forms). */
  buttons: buttonTargetsInput.optional(),
});

/**
 * Puts a booking calendar on a page: a booking section (the one already showing it, or `sectionId`, is updated), or
 * a "Book a call" pop-up (`mode` popup), which the page's buttons can open (`mode` cta, like embedForm's).
 */
export async function embedCalendar(tx: UserTx, scope: Scope, raw: z.input<typeof embedCalendarInput>) {
  const input = embedCalendarInput.parse(raw);
  const sub = scope.subAccountId;
  const page = await sectionPage(tx, sub, input.pageId);
  const cal = await getCalendar(tx, sub, input.calendarId);
  if (!cal) throw new UserFacingError("No calendar with that id in this account.");
  const place = await pageFunnelPlace(tx, sub, input.pageId);
  const afterBooking = place?.nextUrl ? `the funnel's next step (${place.nextStepName})` : "the calendar's confirmation message";
  const mode = input.mode ?? "inline";
  if (mode === "inline") {
    const text = { ...(input.heading !== undefined ? { heading: input.heading ?? "" } : {}), ...(input.subheading !== undefined ? { subheading: input.subheading } : {}) };
    const placed = placeSection(page.content, "booking", input.sectionId, (s) => s.type === "booking" && s.calendarId === cal.id, { calendarId: cal.id, ...text }, input.placement);
    await saveDraft(tx, sub, input.pageId, placed.content);
    return { pageId: input.pageId, calendarId: cal.id, mode, sectionId: placed.sectionId, added: placed.added, popup: null, buttons: [], skippedButtons: [], afterBooking };
  }
  const placed = placePopup(page.content, input, (p) => p.calendarId === cal.id, { name: cal.name, what: "the calendar", show: { calendarId: cal.id } });
  await saveDraft(tx, sub, input.pageId, placed.content);
  const { popup, added, wired, skipped } = placed;
  return { pageId: input.pageId, calendarId: cal.id, mode, sectionId: null, added, popup, buttons: wired, skippedButtons: skipped, afterBooking };
}

/**
 * A pop-up showing a calendar or an order form (`show`): `input.popupId`, else the one already showing it
 * (`matches`), else a new one, with `input.popup`'s settings and header. `mode` cta also points `input.buttons` at it.
 */
function placePopup(
  content: PageContent,
  input: { mode?: "inline" | "popup" | "cta"; popupId?: string; popup?: Record<string, unknown>; heading?: string | null; subheading?: string | null; buttons?: z.infer<typeof buttonTargetsInput> },
  matches: (p: PagePopupEntry) => boolean,
  opts: { name: string; what: string; show: { calendarId?: string; productId?: string } },
) {
  const list = pagePopups(content);
  const current = (input.popupId ? list.find((p) => p.id === input.popupId) : list.find(matches)) ?? null;
  if (input.popupId && !current) throw new UserFacingError("There's no pop-up with that id on the page (list_page_popups).");
  if (current?.id === MAIN_POPUP_ID) throw new UserFacingError(`The main pop-up ("#popup") shows a form; put ${opts.what} in another pop-up.`);
  const id = current?.id ?? newPopupId();
  const given = (input.popup ?? {}) as Partial<PagePopupInput>;
  const entry = {
    ...(current ?? { name: opts.name.slice(0, 80), heading: input.heading ?? null, subheading: input.subheading ?? null, size: "lg" }),
    ...given,
    id,
    formId: null,
    message: null,
    calendarId: opts.show.calendarId ?? null,
    productId: opts.show.productId ?? null,
    ...(input.heading !== undefined ? { heading: input.heading } : {}),
    ...(input.subheading !== undefined ? { subheading: input.subheading } : {}),
  } as PagePopupInput;
  let next = withPagePopups(content, current ? list.map((p) => (p.id === id ? (entry as PagePopupEntry) : p)) : [...list, entry as PagePopupEntry]);
  const popup = { ...(pagePopups(next).find((p) => p.id === id) as PagePopupEntry), href: popupHref(id) };
  let wired: Wired[] = [];
  let skipped: Wired[] = [];
  if (input.mode === "cta") {
    const r = wirePageButtons(next, input.buttons ?? "all", popup.href);
    next = r.content;
    wired = r.wired;
    skipped = r.skipped;
  }
  return { content: next, popup, added: !current, wired, skipped };
}

/** Updates the section `sectionId` (it must be of `type`), else the first matching one, else adds a new one. */
function placeSection(content: PageContent, type: "booking" | "checkout" | "form", sectionId: string | undefined, matches: (s: StoredSection) => boolean, patch: Record<string, unknown>, where: Placement | undefined) {
  const existing = sectionId ? content.sections.find((s) => s.id === sectionId) : content.sections.find(matches);
  if (sectionId && (!existing || existing.type !== type)) throw new UserFacingError(`That section isn't a ${type === "checkout" ? "order form" : type} section.`);
  if (existing) {
    const next = { ...existing, ...patch } as StoredSection;
    return { content: { ...content, sections: content.sections.map((s) => (s.id === existing.id ? next : s)) }, sectionId: existing.id, added: false };
  }
  const id = newSectionId();
  const section = { ...blankSection(type), ...patch, id } as StoredSection;
  return { content: { ...content, sections: insertAt(content.sections, section, where ?? {}) }, sectionId: id, added: true };
}

// ── Order forms ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const quickProductInput = z.object({
  name: z.string().trim().min(1, "Name the product").max(200),
  price: z.number().min(1, "Price must be at least 1").max(1_000_000),
  currency: z.enum(CURRENCIES).default("INR"),
  description: z.string().trim().max(2000).nullable().optional(),
  provider: z.enum(PROVIDER_KEYS).optional(),
});

export const embedOrderFormInput = z.object({
  pageId: z.uuid(),
  /** An existing product, or `product` to create one (one-time payment). */
  productId: z.uuid().optional(),
  product: quickProductInput.optional(),
  /** An order bump on the checkout: another product ticked on the same payment. */
  bump: z.object({ productId: z.uuid().nullable(), headline: z.string().trim().max(200).nullable().optional(), description: z.string().trim().max(1000).nullable().optional() }).optional(),
  /** The one-click upsell shown after paying (and an optional downsell). */
  upsell: z.object({ productId: z.uuid().nullable(), headline: z.string().trim().max(200).nullable().optional(), downsellProductId: z.uuid().nullable().optional() }).optional(),
  sectionId: z.string().max(64).optional(),
  placement: placementInput.optional(),
  heading: z.string().trim().max(200).nullable().optional(),
  subheading: z.string().trim().max(500).nullable().optional(),
  /** inline (default): an order form section; popup: a "Buy now" pop-up with it; cta: a pop-up the page's buttons open. */
  mode: z.enum(["inline", "popup", "cta"]).optional(),
  /** popup / cta: the pop-up's name, header and when it opens by itself (see page-popups.ts). */
  popup: z.record(z.string(), z.unknown()).optional(),
  /** popup / cta: which pop-up to update (else the one already showing this product, else a new one). */
  popupId: z.string().max(30).optional(),
  /** cta: the buttons that open it ("all" by default: free buttons only, as for forms). */
  buttons: buttonTargetsInput.optional(),
});

/**
 * Puts an order form (a checkout) on a page, creating the product first when asked, with its order bump and upsell:
 * an order form section, or a "Buy now" pop-up (`mode` popup) the page's buttons can open (`mode` cta). Nobody pays
 * until a visitor does: the product uses the account's connected payment gateway.
 */
export async function embedOrderForm(tx: UserTx, scope: Scope, raw: z.input<typeof embedOrderFormInput>) {
  const input = embedOrderFormInput.parse(raw);
  const sub = scope.subAccountId;
  if (!input.productId === !input.product) throw new UserFacingError("Give productId (an existing product) or product (to create one), not both.");
  const page = await sectionPage(tx, sub, input.pageId);
  let productId = input.productId ?? null;
  let created = false;
  if (input.product) {
    const accounts = await connectedGateways(tx, sub);
    const provider: ProviderKey = input.product.provider ?? ((accounts.find((a) => a.provider === "razorpay") ?? accounts.find((a) => gatewayTakes(a.provider, input.product!.currency)))?.provider as ProviderKey | undefined) ?? "razorpay";
    productId = await createProduct(tx, scope, {
      name: input.product.name,
      description: input.product.description ?? null,
      price: input.product.price,
      currency: input.product.currency,
      provider,
      tags: [],
      successMessage: null,
      redirectUrl: null,
      billing: "one_time",
    });
    created = true;
  }
  const product = await getProduct(tx, sub, productId!);
  if (!product) throw new UserFacingError("No product with that id in this account.");
  if (input.bump) await setOrderBump(tx, sub, product.id, { bumpProductId: input.bump.productId, headline: input.bump.headline ?? null, description: input.bump.description ?? null });
  if (input.upsell) {
    await setProductOffers(tx, sub, product.id, { upsellProductId: input.upsell.productId, upsellHeadline: input.upsell.headline ?? null, downsellProductId: input.upsell.downsellProductId ?? null });
  }
  const out = { pageId: input.pageId, productId: product.id, productCreated: created, price: product.amount / 100, currency: product.currency, checkoutUrl: `/pay/${product.id}` };
  const mode = input.mode ?? "inline";
  if (mode === "inline") {
    const text = { ...(input.heading !== undefined ? { heading: input.heading ?? "" } : {}), ...(input.subheading !== undefined ? { subheading: input.subheading } : {}) };
    const placed = placeSection(page.content, "checkout", input.sectionId, (s) => s.type === "checkout" && s.productId === product.id, { productId: product.id, ...text }, input.placement);
    await saveDraft(tx, sub, input.pageId, placed.content);
    return { ...out, mode, sectionId: placed.sectionId, added: placed.added, popup: null, buttons: [] as Wired[], skippedButtons: [] as Wired[] };
  }
  const placed = placePopup(page.content, input, (p) => p.productId === product.id, { name: product.name, what: "the order form", show: { productId: product.id } });
  await saveDraft(tx, sub, input.pageId, placed.content);
  return { ...out, mode, sectionId: null, added: placed.added, popup: placed.popup, buttons: placed.wired, skippedButtons: placed.skipped };
}
