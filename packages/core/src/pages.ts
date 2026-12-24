import { funnels, funnelSteps, pages, websites, type UserTx } from "@asr/db";
import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isGoogleDriveLink } from "./course-video";
import { assertNoNewDriveVideo } from "./drive-video";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { POPUP_FORM_FIELDS } from "./form-schema";
import { cleanTracking, type TrackingValues } from "./tracking";
import { isTrackingKey } from "./tracking-fields";
import { checkEmailTypo } from "./lead-check";
import { cleanPopupImage } from "./popup-header";
import { popupCalendarIds } from "./page-popup-links";
import { HTML_BOOKING_FORM, HTML_BOOKING_FRAME } from "./page-calendar";
import { isFontName } from "./form-theme";
import { createForm } from "./forms";
import { syncHtmlForms } from "./html-form-sync";
import { syncGlobalNodes, syncGlobalSections } from "./global-sections";
import { funnelLookSchema } from "./funnel-look";
import { cleanPageTokens } from "./page-tokens";
import { asBuilderContent, blankSection, customCssSchema, isHtmlPage, MAX_PAGE_SECTIONS, pageHtmlSchema, parsePageContent, readPageContent, trackingCodeSchema, type PageContent, type Section, type StoredSection } from "./page-schema";
import { slugify } from "./tenancy";
import type { PageNode } from "./page-tree/types";
import { sectionsOf } from "./page-tree/walk";
import { readContentV2, treeStamp } from "./page-tree/ops";
import { funnelMergeFields, parseFunnelSettings } from "./funnel-settings";
import { watchPageBookDelay } from "./page-book-delay";
import { appOrigin } from "./trigger-links";
import { firstNextStepLink, type NextStepCandidate } from "./funnel-next-step";
import { webinarJoinPath } from "./webinars";
import { renderTemplate, type MergeContext } from "./merge-fields";
import { descNullsLast } from "./sql-order";

export const withIds = (sections: Section[]): StoredSection[] => sections.map((s) => ({ ...s, id: randomUUID().slice(0, 8) }));

export function emptyPage(primaryColor = "#4f46e5", font: "sans" | "serif" = "sans"): PageContent {
  return {
    theme: { primaryColor, style: "light", font },
    seo: { title: "", description: "" },
    sections: withIds([blankSection("hero"), blankSection("features"), blankSection("cta")]),
  };
}

/** A page's web address: lowercase letters, numbers and dashes (the `pages_slug_check` constraint). */
export const pageSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/, "Use lowercase letters, numbers and dashes");
const titleInput = z.string().trim().min(1, "Give the page a name").max(120);

export async function listPages(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: pages.id,
      title: pages.title,
      slug: pages.slug,
      updatedAt: pages.updatedAt,
      publishedAt: pages.publishedAt,
      hasUnpublishedChanges: sql<boolean>`${pages.publishedContent} is distinct from ${pages.content}`,
      isHtml: sql<boolean>`(${pages.content} ->> 'html') is not null`,
    })
    .from(pages)
    .where(eq(pages.subAccountId, subAccountId))
    .orderBy(descNullsLast(pages.updatedAt));
}

export async function getPage(tx: UserTx, subAccountId: string, pageId: string) {
  const [row] = await tx
    .select({
      ...getTableColumns(pages),
      // Compared in the database: jsonb equality ignores key order, which parsing the content changes.
      liveInSync: sql<boolean>`coalesce(${pages.publishedContent} = ${pages.content}, false)`,
    })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  if (!row) return null;
  // Content that doesn't match the schema still opens (unreadable parts left out, listed in contentIssues).
  const { content, issues } = readPageContent(row.content);
  return { ...row, content, contentIssues: issues };
}

function rethrow(error: unknown): never {
  if (isUniqueViolation(error)) throw new UserFacingError("Another page already uses that web address.");
  if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to pages here.");
  throw error;
}

/** Creates a page; picks a free web address from the title unless one is given. */
export async function createPage(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { title: string; slug?: string; content: PageContent },
): Promise<{ id: string; slug: string }> {
  const title = titleInput.parse(input.title);
  const content = parsePageContent(input.content);
  let slug = input.slug ? pageSlugSchema.parse(input.slug) : slugify(title).slice(0, 60) || "page";
  if (!input.slug) {
    const taken = await tx
      .select({ slug: pages.slug })
      .from(pages)
      .where(and(eq(pages.subAccountId, scope.subAccountId), sql`${pages.slug} like ${`${slug}%`}`));
    const used = new Set(taken.map((t) => t.slug));
    for (let n = 2; used.has(slug); n++) slug = `${slugify(title).slice(0, 56) || "page"}-${n}`;
  }
  try {
    const [row] = await tx
      .insert(pages)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, title, slug, content, createdBy: scope.userId })
      .returning({ id: pages.id, slug: pages.slug });
    return row!;
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Saves a page's draft. Global sections on it are kept in step (docs/FUNNELS.md "Global sections"; `editedGlobals`:
 * see syncGlobalSections). Returns the sections when copies of global sections were brought up to date, so the editor
 * can show them.
 */
export async function savePageContent(tx: UserTx, subAccountId: string, pageId: string, content: unknown, opts: { editedGlobals?: string[] } = {}): Promise<{ sections: StoredSection[] | null; root?: PageNode[] }> {
  let parsed = parsePageContent(content);
  // A funnel's watch page uses the funnel's "Book your call" delay (one stored value): its section keeps none of its own.
  if (parsed.sections.some((x) => x.type === "vsl_watch" && x.unlockMinutes != null) && (await watchPageBookDelay(tx, subAccountId, pageId))) {
    parsed.sections = parsed.sections.map((x) => (x.type === "vsl_watch" ? { ...x, unlockMinutes: null } : x));
  }
  // A locked VSL player takes no new Google Drive link (docs/FUNNELS.md "Videos for VSLs and webinars"); one already
  // saved on this page can stay until it's replaced.
  const vslUrls = (sections: unknown) =>
    (Array.isArray(sections) ? sections : []).flatMap((x: { type?: unknown; videoUrl?: unknown }) => (x?.type === "vsl_watch" && typeof x.videoUrl === "string" ? [x.videoUrl] : []));
  const driveVsl = vslUrls(parsed.sections).filter((u) => isGoogleDriveLink(u));
  if (driveVsl.length) {
    const [current] = await tx.select({ content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
    const kept = vslUrls((current?.content as { sections?: unknown } | undefined)?.sections);
    for (const url of driveVsl) assertNoNewDriveVideo(url, kept);
  }
  const synced = await syncGlobalSections(tx, subAccountId, pageId, parsed.sections, { edited: opts.editedGlobals });
  parsed.sections = synced.sections;
  // Content v2: changes made to the derived sections above (global sections, the watch page's delay) go to the tree.
  if (parsed.version === 2) parsed = parsePageContent(parsed);
  // Global sections made from the builder's own parts live in the tree.
  let treeChanged = false;
  if (parsed.version === 2 && parsed.root) {
    const nodes = await syncGlobalNodes(tx, subAccountId, pageId, parsed.root, { edited: opts.editedGlobals });
    if (nodes.changed) {
      treeChanged = true;
      parsed = parsePageContent({ ...parsed, root: nodes.root, sections: sectionsOf(nodes.root) });
    }
  }
  // The page's own tracking code is edited separately (savePageTrackingCode); editors that don't send it keep it.
  const keepCode = parsed.headCode === undefined && parsed.bodyCode === undefined;
  const rows = await tx
    .update(pages)
    .set({ content: keepCode ? sql`${JSON.stringify(parsed)}::jsonb || jsonb_strip_nulls(jsonb_build_object('headCode', ${pages.content} -> 'headCode', 'bodyCode', ${pages.content} -> 'bodyCode'))` : parsed })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
    .returning({ id: pages.id });
  if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  const changed = synced.changed || treeChanged;
  return { sections: changed ? parsed.sections : null, ...(parsed.version === 2 && changed ? { root: parsed.root } : {}) };
}

/**
 * Copies one section of a page into another page of the same account (docs/FUNNELS.md "Copying a section to another
 * page", GHL's copy and paste between pages). The copy gets a new id and goes into the target's draft, at the end or at
 * `position` (0 = top); the target goes live when it's published. Both pages must be section pages, not HTML ones.
 * The copy is taken from the source's saved draft. Returns the new section's id.
 */
export async function copySectionToPage(
  tx: UserTx,
  subAccountId: string,
  input: { fromPageId: string; sectionId: string; toPageId: string; position?: number },
): Promise<{ sectionId: string; type: string }> {
  const from = await getPage(tx, subAccountId, input.fromPageId);
  if (!from) throw new UserFacingError("That page no longer exists.");
  const section = from.content.sections.find((s) => s.id === input.sectionId);
  if (!section) throw new UserFacingError("That section is no longer on the page. Save the page and try again.");
  const to = input.toPageId === input.fromPageId ? from : await getPage(tx, subAccountId, input.toPageId);
  if (!to) throw new UserFacingError("The page to copy to no longer exists.");
  if (isHtmlPage(to.content)) throw new UserFacingError("That's a website (HTML) page: sections can only be copied to section pages.");
  if (to.content.sections.length >= MAX_PAGE_SECTIONS) throw new UserFacingError(`That page already has ${MAX_PAGE_SECTIONS} sections, the most a page can have.`);
  const copy = { ...structuredClone(section), id: randomUUID().replace(/-/g, "").slice(0, 8) };
  const sections = [...to.content.sections];
  const at = input.position === undefined ? sections.length : Math.max(0, Math.min(sections.length, Math.trunc(input.position)));
  sections.splice(at, 0, copy);
  await savePageContent(tx, subAccountId, to.id, { ...to.content, headCode: undefined, bodyCode: undefined, sections });
  return { sectionId: copy.id, type: copy.type };
}

/**
 * Changes a page's search and share details in its draft (both kinds of page): title, description, share image
 * (https) and "hide from search engines". Omitted fields keep their value. Goes live when the page is published.
 */
export async function setPageSeo(tx: UserTx, subAccountId: string, pageId: string, input: { title?: string; description?: string; image?: string | null; noindex?: boolean }) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  const seo = { ...page.content.seo };
  if (input.title !== undefined) seo.title = input.title.trim().slice(0, 200);
  if (input.description !== undefined) seo.description = input.description.trim().slice(0, 500);
  if (input.image !== undefined) {
    const raw = (input.image ?? "").trim();
    if (raw && !cleanPopupImage(raw)) throw new UserFacingError("Use an https:// image link for the share image.");
    seo.image = raw ? cleanPopupImage(raw)! : "";
  }
  if (input.noindex !== undefined) seo.noindex = input.noindex;
  const rows = await tx
    .update(pages)
    .set({ content: sql`jsonb_set(${pages.content}, '{seo}', ${JSON.stringify(seo)}::jsonb)` })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
    .returning({ id: pages.id });
  if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  return seo;
}

/**
 * Sets a section page's heading and body fonts (docs/FUNNELS.md "Page fonts"): a Google font name, or null / "" for the
 * page's Modern / Classic font. Omitted ones are kept. Goes live when the page is published.
 */
export async function setPageFonts(tx: UserTx, subAccountId: string, pageId: string, input: { headingFont?: string | null; bodyFont?: string | null }) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  if (isHtmlPage(page.content)) throw new UserFacingError("This is a website (HTML) page: set its fonts in its HTML.");
  const theme = { ...page.content.theme };
  for (const key of ["headingFont", "bodyFont"] as const) {
    const v = input[key];
    if (v === undefined) continue;
    const name = (v ?? "").trim();
    if (name && !isFontName(name)) throw new UserFacingError("Use a Google font name like Poppins (letters, digits and spaces).");
    if (name) theme[key] = name;
    else delete theme[key];
  }
  const rows = await tx
    .update(pages)
    .set({ content: sql`jsonb_set(${pages.content}, '{theme}', ${JSON.stringify(theme)}::jsonb)` })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
    .returning({ id: pages.id });
  if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  return theme;
}

/** Sets a page's own head / body code (needs funnels.custom_code; the database refuses others). Goes live when the page is published. */
export async function savePageTrackingCode(tx: UserTx, subAccountId: string, pageId: string, input: { headCode: string; bodyCode: string }) {
  const patch = { headCode: trackingCodeSchema.parse(input.headCode), bodyCode: trackingCodeSchema.parse(input.bodyCode) };
  try {
    const rows = await tx
      .update(pages)
      .set({ content: sql`${pages.content} || ${JSON.stringify(patch)}::jsonb` })
      .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
      .returning({ id: pages.id });
    if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(CUSTOM_CODE_DENIED);
    throw error;
  }
}

/** Shown when someone without funnels.custom_code tries to add or change tracking code. */
export const CUSTOM_CODE_DENIED = "Adding or changing custom code needs the \"Custom code on pages (head/body scripts)\" permission. Ask an admin to turn it on for your role.";

/**
 * Creates the usual opt-in form (name, phone, email, consent, UTM) as this page's popup, so
 * buttons linking to "#popup" open it. Returns the new form's id.
 */
export async function addPopupForm(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, pageId: string) {
  const page = await getPage(tx, scope.subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  const formId = await createForm(tx, scope, `${page.title.slice(0, 100)} popup`, {
    fields: POPUP_FORM_FIELDS,
    settings: { submitLabel: "Continue", successMessage: "Thank you! You're in." },
  });
  const popup = { formId, heading: page.content.popup?.heading ?? "Reserve your spot", subheading: page.content.popup?.subheading ?? "Enter your details below." };
  await savePageContent(tx, scope.subAccountId, pageId, { ...page.content, popup });
  return formId;
}

export async function updatePageDetails(tx: UserTx, subAccountId: string, pageId: string, input: { title: string; slug: string }) {
  try {
    await tx
      .update(pages)
      .set({ title: titleInput.parse(input.title), slug: pageSlugSchema.parse(input.slug) })
      .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  } catch (error) {
    rethrow(error);
  }
}

/** Makes the current draft live, and its global sections live on the other published pages using them. */
export async function publishPage(tx: UserTx, subAccountId: string, pageId: string) {
  const [row] = await tx.select({ content: pages.content }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  const sections = (row?.content as { sections?: StoredSection[] } | undefined)?.sections;
  if (sections?.some((s) => s.globalId)) await syncGlobalSections(tx, subAccountId, pageId, sections, { edited: [], publish: true });
  const root = (row?.content as { root?: PageNode[] } | undefined)?.root;
  if (root?.length) await syncGlobalNodes(tx, subAccountId, pageId, root, { edited: [], publish: true });
  await tx
    .update(pages)
    .set({ publishedContent: sql`${pages.content}`, publishedAt: new Date() })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
}

export async function unpublishPage(tx: UserTx, subAccountId: string, pageId: string) {
  await tx
    .update(pages)
    .set({ publishedContent: null, publishedAt: null })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
}

export async function deletePage(tx: UserTx, subAccountId: string, pageId: string) {
  await tx.delete(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
}

/** Fills merge tags in every text of a page (links included); unknown tags become empty. */
export function fillPageContent(content: PageContent, ctx: MergeContext): PageContent {
  const fill = (v: unknown): unknown => {
    if (typeof v === "string") return v.includes("{{") ? renderTemplate(v, ctx) : v;
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "id" || k === "formId" || k === "calendarId" ? x : fill(x)]));
    return v;
  };
  return fill(content) as PageContent;
}

export type PublishedPage = {
  id: string;
  title: string;
  content: PageContent;
  publishedAt: Date;
  businessName: string;
  branding: { logoUrl?: string; primaryColor?: string };
  /**
   * A funnel page with a booking calendar: the funnel's next step (a published page, or a checkout or link step).
   * Visitors go there once booked instead of seeing "You're booked!" (docs/CALENDARS.md). A page step is on the verified
   * domain its page is live on (https://<domain>/<slug>), else on the app's address (/p/<account>/<slug>).
   */
  afterBooking?: string | null;
  /** afterBooking is one of the account's own pages (it gets the contact link), not a checkout or outside link. */
  afterBookingPage?: boolean;
};

type PageValues = {
  custom_values: Record<string, string>;
  /** The business phone and address, only when the page uses them (0972). */
  location?: { phone: string | null; address: string | null } | null;
  funnel: { name: string; settings: unknown; webinar_id?: string | null; host?: string | null; next?: NextStepCandidate[] } | null;
};

/**
 * For visitors: run with withAnon(). Returns null unless the page is published. `valuesPageId`: fill
 * {{funnel.*}} (and find the next step) from another page's funnel (a split test's variant B shown at page A's address).
 */
export async function getPublishedPage(tx: UserTx, subAccountId: string, slug: string, options: { valuesPageId?: string } = {}): Promise<PublishedPage | null> {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || !pageSlugSchema.safeParse(slug).success) return null;
  const rows = await tx.execute<{
    id: string;
    title: string;
    content: unknown;
    published_at: string;
    sub_account_name: string;
    branding: PublishedPage["branding"];
  }>(sql`select * from app.get_published_page(${subAccountId}, ${slug})`);
  const r = rows[0];
  if (!r) return null;
  // A section that no longer parses is left out rather than taking the whole live page down.
  let content = readPageContent(r.content).content;
  let afterBooking: string | null = null;
  let afterBookingPage = false;
  // {{custom_values.*}}, {{location.name}} (and .phone, .address) and, on a funnel's pages, {{funnel.*}}; a booking calendar's next step.
  // (HTML pages are served as written; their booking forms still get the funnel's next step.)
  const json = isHtmlPage(content) ? "" : JSON.stringify(content);
  const merges = json.includes("{{");
  // Typed booking sections and pop-ups, or a custom page's own booking form or booking page in a frame (booking.js
  // reads the next step from the page, and takes over from the frame once it's booked).
  const booking = json ? content.sections.some((s) => s.type === "booking" && s.calendarId) || popupCalendarIds(content).length > 0 : isHtmlPage(content) && (HTML_BOOKING_FORM.test(content.html ?? "") || HTML_BOOKING_FRAME.test(content.html ?? ""));
  if (merges || booking) {
    const [v] = await tx.execute<{ v: PageValues | null }>(sql`select app.published_page_values(${options.valuesPageId ?? r.id}::uuid) as v`);
    const values = v?.v;
    const origin = appOrigin();
    const joinOrigin = values?.funnel?.host ? `https://${values.funnel.host}` : origin;
    const funnel = values?.funnel ? funnelMergeFields(values.funnel.name, parseFunnelSettings(values.funnel.settings), null, values.funnel.webinar_id && joinOrigin ? `${joinOrigin}${webinarJoinPath(values.funnel.webinar_id)}` : null) : null;
    if (merges) content = fillPageContent(content, { custom_values: values?.custom_values ?? {}, location: { name: r.sub_account_name, phone: values?.location?.phone ?? undefined, address: values?.location?.address ?? undefined }, ...(funnel ? { funnel } : {}) } as MergeContext);
    const next = booking && funnel ? firstNextStepLink(values?.funnel?.next ?? [], { origin, subAccountId, merge: funnel }) : null;
    afterBooking = next?.url ?? null;
    afterBookingPage = next?.page ?? false;
  }
  return {
    id: r.id,
    title: r.title,
    // Drawn exactly as the builder draws it: a v1 page as its tree of blocks (custom CSS, .n-<id> classes).
    content: asBuilderContent(content),
    publishedAt: new Date(r.published_at),
    businessName: r.sub_account_name,
    branding: r.branding ?? {},
    afterBooking,
    afterBookingPage,
  };
}

// ---------------------------------------------------------------------------------------------
// Website pages: a whole HTML document (content.html), e.g. written by an AI through MCP.

/** Where a website page's forms post: written as {{form_action}} in the HTML. */
export const siteFormPath = (pageId: string) => `/api/forms/site/${pageId}`;

/** The HTML as served to visitors: {{form_action}} becomes this page's form address. */
export function renderSiteHtml(html: string, pageId: string) {
  return html.replace(/\{\{\s*form_action\s*\}\}/g, siteFormPath(pageId));
}

/** Creates a draft website page from a whole HTML document. */
/**
 * A new website page from HTML. `<form data-asr-form>` forms in it are created or updated from the HTML's inputs
 * (docs/CUSTOM-PAGES.md "Forms from your HTML"); `forms` says what happened to each.
 */
export async function createHtmlPage(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: { title: string; slug?: string; html: string }) {
  const synced = await syncHtmlForms(tx, scope.subAccountId, pageHtmlSchema.parse(input.html), { pageTitle: input.title });
  const html = pageHtmlSchema.parse(synced.html);
  const page = await createPage(tx, scope, { title: input.title, slug: input.slug || undefined, content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [], html } });
  return { ...page, html, forms: synced.forms };
}

/** Replaces a website page's draft HTML (publish to make it live); its `data-asr-form` forms are synced as in createHtmlPage. */
export async function saveHtmlPage(tx: UserTx, subAccountId: string, pageId: string, html: string) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  if (!isHtmlPage(page.content)) throw new UserFacingError("This page is built from sections, not HTML.");
  const synced = await syncHtmlForms(tx, subAccountId, pageHtmlSchema.parse(html), { pageTitle: page.title, previousHtml: typeof page.content.html === "string" ? page.content.html : undefined });
  const saved = pageHtmlSchema.parse(synced.html);
  await savePageContent(tx, subAccountId, pageId, { ...page.content, html: saved });
  return { html: saved, forms: synced.forms };
}

export const CONTACT_KEYS: Record<string, "email" | "phone" | "name" | "first_name" | "last_name"> = {
  email: "email", email_address: "email", mail: "email",
  phone: "phone", phone_number: "phone", mobile: "phone", mobile_number: "phone", whatsapp: "phone", whatsapp_number: "phone", tel: "phone", telephone: "phone",
  name: "name", full_name: "name", fullname: "name", your_name: "name",
  first_name: "first_name", firstname: "first_name", fname: "first_name",
  last_name: "last_name", lastname: "last_name", lname: "last_name", surname: "last_name",
};

/**
 * A website form's fields: the contact's details (by common field names) and everything else
 * (saved as a note). Fields starting with "_" are controls (_redirect, _hp), not answers.
 */
export function siteFormFields(raw: Record<string, string>) {
  const contact: Record<string, string> = {};
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw).slice(0, 120)) {
    const v = String(value ?? "").trim();
    // Tracking inputs (added to every website form automatically) go to Tracking details, not the note.
    if (!v || key.startsWith("_") || isTrackingKey(key)) continue;
    const norm = key.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const as = CONTACT_KEYS[norm];
    if (as === "name") {
      const [first, ...rest] = v.split(/\s+/);
      contact.first_name ??= first!.slice(0, 100);
      if (rest.length) contact.last_name ??= rest.join(" ").slice(0, 100);
    } else if (as && !contact[as]) contact[as] = v.slice(0, as === "email" ? 254 : 100);
    else if (Object.keys(fields).length < 40) fields[key.slice(0, 64)] = v.slice(0, 5000);
  }
  if (contact.email) contact.email = contact.email.toLowerCase();
  return { contact, fields };
}

/**
 * For visitors (withAnon): a form sent from a published website page. Returns the contact id.
 * `tracking` is what the route captured (the page's tracking inputs, the request's IP and browser).
 */
export async function submitSiteForm(tx: UserTx, pageId: string, raw: Record<string, string>, tracking: TrackingValues = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) throw new UserFacingError("This form isn't available.");
  const { contact, fields } = siteFormFields(raw);
  if (contact.email && !z.email().safeParse(contact.email).success) throw new UserFacingError("Please enter a valid email address.");
  if (contact.email) {
    const typo = checkEmailTypo(contact.email);
    if (!typo.ok) throw new UserFacingError(typo.error);
  }
  if (!contact.email && !contact.phone) throw new UserFacingError("Please enter your email or phone number.");
  try {
    const [row] = await tx.execute<{ id: string }>(sql`select app.submit_site_form(${pageId}::uuid, ${JSON.stringify(contact)}::jsonb, ${JSON.stringify(fields)}::jsonb, ${JSON.stringify(cleanTracking(tracking))}::jsonb) as id`);
    return row!.id;
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
    if (code === "P0002") throw new UserFacingError("This form isn't available.");
    if (code === "22023") throw new UserFacingError("Please enter your email or phone number.");
    throw error;
  }
}

/**
 * The fingerprint of a section page's tree as stored (`treeStamp`), for editors to tell whether it changed elsewhere since
 * they read it; null for a missing or HTML page.
 */
export async function pageTreeStamp(tx: UserTx, subAccountId: string, pageId: string): Promise<string | null> {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page || isHtmlPage(page.content)) return null;
  return treeStamp(readContentV2(page.content).root);
}

/** A page of the page's funnel or website, for the builder's breadcrumb, page switcher and Pages panel. */
export type PlacePage = { id: string; title: string; slug: string; live: boolean };

/**
 * Where a page lives (docs/FUNNELS.md "The builder (editor)"): its website (pages.website_id) or else the first funnel
 * with a step showing it, with that place's other pages (a funnel's in step order, titled by step name; a website's
 * by title). null for a page in neither. Read as the person (RLS).
 */
export type PagePlace =
  | { kind: "funnel"; id: string; name: string; step: string; pages: PlacePage[] }
  | { kind: "website"; id: string; name: string; pages: PlacePage[] }
  | null;

export async function pagePlace(tx: UserTx, subAccountId: string, pageId: string): Promise<PagePlace> {
  const [p] = await tx.select({ websiteId: pages.websiteId }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  if (!p) return null;
  const live = sql<boolean>`${pages.publishedAt} is not null`;
  if (p.websiteId) {
    const [site] = await tx.select({ id: websites.id, name: websites.name }).from(websites).where(and(eq(websites.subAccountId, subAccountId), eq(websites.id, p.websiteId)));
    if (site) {
      const list = await tx
        .select({ id: pages.id, title: pages.title, slug: pages.slug, live })
        .from(pages)
        .where(and(eq(pages.subAccountId, subAccountId), eq(pages.websiteId, site.id)))
        .orderBy(asc(pages.title));
      return { kind: "website", id: site.id, name: site.name, pages: list };
    }
  }
  const [step] = await tx
    .select({ funnelId: funnels.id, name: funnels.name, step: funnelSteps.name })
    .from(funnelSteps)
    .innerJoin(funnels, eq(funnels.id, funnelSteps.funnelId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.pageId, pageId)))
    .orderBy(asc(funnels.createdAt), asc(funnelSteps.position))
    .limit(1);
  if (!step) return null;
  const list = await tx
    .select({ id: pages.id, title: funnelSteps.name, slug: pages.slug, live })
    .from(funnelSteps)
    .innerJoin(pages, eq(pages.id, funnelSteps.pageId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.funnelId, step.funnelId)))
    .orderBy(asc(funnelSteps.position));
  return { kind: "funnel", id: step.funnelId, name: step.name, step: step.step, pages: list };
}

/** One section page's look (docs/FUNNELS.md "Funnel theme"): set_funnel_look's fields, for this page alone. */
export const pageLookSchema = funnelLookSchema.omit({ forms: true });
export type PageLookInput = z.input<typeof pageLookSchema>;

/** A theme with a look applied: omitted fields kept, a font of "" or null cleared, a token of null cleared, `tokens: null` clears them all. */
export function applyPageLook(theme: PageContent["theme"], input: PageLookInput): PageContent["theme"] {
  const look = pageLookSchema.parse(input);
  const next = { ...theme };
  if (look.primaryColor) next.primaryColor = look.primaryColor.toLowerCase();
  if (look.style) next.style = look.style;
  if (look.font) next.font = look.font;
  for (const key of ["headingFont", "bodyFont"] as const) {
    const v = look[key];
    if (v === undefined) continue;
    if (v) next[key] = v;
    else delete next[key];
  }
  if (look.tokens === null) delete next.tokens;
  else if (look.tokens) {
    const merged: Record<string, unknown> = { ...(next.tokens ?? {}) };
    for (const [k, v] of Object.entries(look.tokens)) {
      if (v === undefined) continue;
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    const clean = cleanPageTokens(merged);
    if (clean) next.tokens = clean;
    else delete next.tokens;
  }
  return next;
}

/**
 * Sets (or with "" / null removes) a section page's custom CSS: its draft; publishing makes it live. Drawn after the
 * page's own styles on the live page, previews and the builder's canvas (docs/FUNNELS.md "Custom CSS").
 */
export async function setPageCustomCss(tx: UserTx, subAccountId: string, pageId: string, css: string | null) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  if (isHtmlPage(page.content)) throw new UserFacingError("This is a website (HTML) page: put its CSS in its HTML.");
  const value = css?.trim() ? customCssSchema.safeParse(css.trim()) : null;
  if (value && !value.success) throw new UserFacingError(value.error.issues[0]?.message ?? "This CSS can't be used.");
  const content = value ? sql`jsonb_set(${pages.content}, '{customCss}', ${JSON.stringify(value.data)}::jsonb)` : sql`${pages.content} - 'customCss'`;
  const rows = await tx
    .update(pages)
    .set({ content })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
    .returning({ id: pages.id });
  if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  return value ? value.data : null;
}

/** Sets one section page's look (its draft; publishing makes it live) and returns the page's theme. */
export async function setPageLook(tx: UserTx, subAccountId: string, pageId: string, input: PageLookInput) {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  if (isHtmlPage(page.content)) throw new UserFacingError("This is a website (HTML) page: its look is in its HTML.");
  const theme = applyPageLook(page.content.theme, input);
  const rows = await tx
    .update(pages)
    .set({ content: sql`jsonb_set(${pages.content}, '{theme}', ${JSON.stringify(theme)}::jsonb)` })
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
    .returning({ id: pages.id });
  if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  return theme;
}
