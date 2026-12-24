import "server-only";
import { loadBookingCalendar } from "@/lib/page-forms";
import { purgeAccountPages } from "@/lib/public-cache";
import {
  clientOrigins,
  clientPageUrl,
  addFunnelStep,
  applyHtmlEdits,
  htmlOutline,
  searchHtml,
  bookingFormSnippet,
  canManage,
  checkTimeZone,
  getCalendar,
  questionInputName,
  slotDays,
  bookingLengths,
  withLength,
  createHtmlPage,
  CUSTOM_PAGE_TOPICS,
  customPageGuide,
  getFunnel,
  getPage,
  isHtmlPage,
  MAX_PAGE_HTML,
  moveFunnelStep,
  pagePreviewPath,
  pagePreviewToken,
  publishPage,
  saveHtmlPage,
  syncPageFunnels,
  syncPageFunnelsQuietly,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Custom pages for outside AIs (docs/CUSTOM-PAGES.md "Building through MCP"): one call saves a whole HTML page (new or
 * existing), syncs its data-asr-form forms, optionally places it in a funnel and publishes it; and the build guide.
 */
export function customPageTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "get_custom_page_guide",
    "How to build a custom page for ASR: whole-HTML pages whose own <form> designs become forms in Forms (answers saved on the contact), multi-step forms, assessments with scores and outcomes, pop-ups, booking and checkout links, funnels, tracking and publishing. Read it before writing a page with save_custom_page.",
    { topic: z.enum(CUSTOM_PAGE_TOPICS).optional().describe("One part only; default: the whole guide") },
    async ({ topic }) => ({ guide: customPageGuide(ctx.origin, topic) }),
    { readOnly: true },
  );

  tool(
    "save_custom_page",
    "Create or update a custom page from a whole HTML document (get_custom_page_guide explains the rules). Forms written as <form data-asr-form=\"auto\" data-asr-form-name=\"…\"> become forms in Forms built from their inputs (the page is saved with the new form's id); <form data-asr-form=\"<form id>\"> gains the inputs it lacks. Pass page_id to replace a page's HTML; otherwise a new draft page is made (title, slug), and with funnel_id it's added as the funnel's step at position (admins). publish: true makes it live; only when the person asked. Returns the page, its forms (each input's field, warnings), a 24-hour preview link and the live address.",
    {
      ...subArg,
      page_id: z.uuid().optional().describe("The page to update (a website / custom HTML page); omit to create one"),
      title: z.string().min(1).max(120).optional().describe("New pages: internal name (required when creating)"),
      slug: z.string().max(64).optional().describe("New pages: web address, lowercase with dashes; default from the title"),
      html: z.string().min(1).max(MAX_PAGE_HTML).describe("The complete HTML document"),
      funnel_id: z.uuid().optional().describe("New pages: add the page to this funnel as a step (admins)"),
      step_name: z.string().min(1).max(80).optional().describe("With funnel_id: the step's name (default: the title)"),
      position: z.number().int().min(1).optional().describe("With funnel_id: 1 = first; default after the last step"),
      publish: z.boolean().default(false).describe("Make the page live now (only when the person asked)"),
    },
    async ({ sub_account_id, page_id, title, slug, html, funnel_id, step_name, position, publish }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const sub = a.scope.subAccountId;
      if (page_id && (funnel_id || slug || title)) throw new UserFacingError("With page_id only the HTML changes: use update_page_details for its name or address, and add_funnel_step to put it in a funnel.");
      if (!page_id && !title) throw new UserFacingError("Give a title for the new page (or page_id to update one).");
      if (funnel_id && !canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      const result = await ctx.as(async (tx) => {
        let id: string;
        let created = false;
        let forms;
        if (page_id) {
          const page = await getPage(tx, sub, page_id);
          if (!page) throw new UserFacingError("No page with that id.");
          if (!isHtmlPage(page.content)) throw new UserFacingError("That page is built from sections: use update_page / update_section, or make a new custom page.");
          forms = (await saveHtmlPage(tx, sub, page_id, html)).forms;
          id = page_id;
        } else {
          let afterStepId: string | null = null;
          let funnelSteps = 0;
          if (funnel_id) {
            const f = await getFunnel(tx, sub, funnel_id);
            if (!f) throw new UserFacingError("No funnel with that id.");
            funnelSteps = f.steps.length;
            afterStepId = position === undefined || position > f.steps.length ? (f.steps.at(-1)?.id ?? null) : position === 1 ? null : f.steps[position - 2]!.id;
          }
          const page = await createHtmlPage(tx, a.scope, { title: title!, slug, html });
          id = page.id;
          created = true;
          forms = page.forms;
          if (funnel_id) {
            const step = await addFunnelStep(tx, a.scope, funnel_id, { kind: "existing_page", pageId: id, name: step_name ?? title, afterStepId });
            if (position === 1 && funnelSteps) await moveFunnelStep(tx, sub, funnel_id, step.id, 0);
          }
        }
        if (publish) {
          await publishPage(tx, sub, id);
          if (canManage(a.level)) await syncPageFunnels(tx, sub, id);
          else if (forms.length) await syncPageFunnelsQuietly(tx, sub, id);
        } else if (forms.length) {
          // A form on a funnel step's page goes on to the funnel's next step.
          await syncPageFunnelsQuietly(tx, sub, id);
        }
        const page = (await getPage(tx, sub, id))!;
        const { token, expiresAt } = pagePreviewToken(id, 24);
        return {
          id,
          created,
          title: page.title,
          slug: page.slug,
          published: page.publishedAt !== null,
          forms,
          editorUrl: `${ctx.origin}/s/${sub}/pages/${id}`,
          previewUrl: `${ctx.origin}${pagePreviewPath(sub, id, token)}`,
          previewExpiresAt: expiresAt.toISOString(),
          liveUrl: clientPageUrl(await clientOrigins(tx, sub, { preferred: ctx.origin }), sub, page.slug),
          ...(funnel_id ? { funnelUrl: `${ctx.origin}/s/${sub}/funnels/${funnel_id}` } : {}),
        };
      });
      if (publish) purgeAccountPages(sub);
      return result;
    },
  );

  /** A custom HTML page of the account, read as the person (RLS). */
  const htmlPage = async (sub_account_id: string | undefined, page_id: string) => {
    const a = await ctx.account(sub_account_id);
    requireModuleAccess(a, "funnels");
    const sub = a.scope.subAccountId;
    return ctx.as(async (tx) => {
      const page = await getPage(tx, sub, page_id);
      if (!page) throw new UserFacingError("No page with that id.");
      if (!isHtmlPage(page.content)) throw new UserFacingError("That page is built from sections, not HTML: use get_page and update_section.");
      return { sub, page, html: page.content.html as string };
    });
  };

  tool(
    "get_page_html",
    "A custom HTML page's current draft. Without search: its outline (sections and headings) and the whole HTML (pages over 60,000 characters return the outline only; then search). With search: each place the text occurs with the HTML around it, to copy exact text for edit_page_html.",
    {
      ...subArg,
      page_id: z.uuid(),
      search: z.string().min(1).max(500).optional().describe("Text to find (case-insensitive): returns each place it occurs with the HTML around it, instead of the whole page"),
      around: z.number().int().min(50).max(3000).optional().describe("With search: characters of HTML to show around each match (default 400)"),
    },
    async ({ sub_account_id, page_id, search, around }) => {
      const { page, html } = await htmlPage(sub_account_id, page_id);
      const base = { id: page.id, title: page.title, slug: page.slug, length: html.length };
      if (search) {
        const matches = searchHtml(html, search, { around });
        return { ...base, matches, ...(matches.length ? {} : { note: "Not found. Search for a shorter piece of visible text." }) };
      }
      const outline = htmlOutline(html);
      return html.length > 60_000 ? { ...base, outline, note: "Long page: search for the part to change." } : { ...base, outline, html };
    },
    { readOnly: true, strict: true },
  );

  tool(
    "edit_page_html",
    "Change part of a custom HTML page's draft with exact find / replace edits, leaving the rest as it is: use it instead of resending the whole page with save_custom_page. Copy each find exactly from get_page_html (whitespace included). Forms in the page are synced as on save_custom_page (forms in the reply). The live page changes only when it's published.",
    {
      ...subArg,
      page_id: z.uuid(),
      edits: z
        .array(
          z.object({
            find: z.string().min(1).max(20_000).describe("Exact current HTML to replace (copied from get_page_html, whitespace included); must occur exactly once unless all is true"),
            replace: z.string().max(200_000).describe("The new HTML in its place (empty removes it)"),
            all: z.boolean().optional().describe("Replace every occurrence"),
          }),
        )
        .min(1)
        .max(40)
        .describe("Applied in order; if any find doesn't match, nothing is saved"),
    },
    async ({ sub_account_id, page_id, edits }) => {
      const { sub, page, html } = await htmlPage(sub_account_id, page_id);
      const next = applyHtmlEdits(html, edits);
      const saved = await ctx.as(async (tx) => {
        const out = await saveHtmlPage(tx, sub, page.id, next.html);
        if (out.forms.length) await syncPageFunnelsQuietly(tx, sub, page.id);
        return out;
      });
      return { ok: true, page_id: page.id, replaced: next.replaced, length: next.html.length, ...(saved?.forms.length ? { forms: saved.forms } : {}) };
    },
    { strict: true },
  );

  /** The person's own read of the calendar (RLS), then its public booking data. */
  const bookingCalendar = async (sub_account_id: string | undefined, calendar_id: string) => {
    const a = await ctx.account(sub_account_id);
    requireModuleAccess(a, "calendars");
    const own = await ctx.as((tx) => getCalendar(tx, a.scope.subAccountId, calendar_id));
    if (!own) throw new UserFacingError("No calendar with that id.");
    const cal = await loadBookingCalendar(calendar_id);
    if (!cal || cal.status !== "active") throw new UserFacingError("That calendar is paused: turn it on to take bookings (update_calendar).");
    return cal;
  };

  tool(
    "get_calendar_slots",
    "A calendar's open booking times, the same ones its booking page and booking.js forms offer, grouped by date in time_zone (default: the calendar's), plus its booking questions with the input name a custom booking form uses for each.",
    { ...subArg, calendar_id: z.uuid(), time_zone: z.string().max(64).optional().describe("e.g. Asia/Kolkata"), days: z.number().int().min(1).max(366).optional().describe("Only the next N days"),
      duration_minutes: z.number().int().min(5).max(480).optional().describe("Lengths to choose from: the times for one of the calendar's lengths (default its own)") },
    async ({ sub_account_id, calendar_id, time_zone, days, duration_minutes }) => {
      const cal = await bookingCalendar(sub_account_id, calendar_id);
      const tz = checkTimeZone(time_zone) ?? cal.timezone;
      const lengths = bookingLengths(cal);
      const length = duration_minutes ?? cal.durationMinutes;
      if (!lengths.includes(length)) throw new UserFacingError(`This calendar offers ${lengths.join(", ")} minutes. Pass one of those as duration_minutes.`);
      return {
        calendar: { id: cal.id, name: cal.name, durationMinutes: cal.durationMinutes, lengths, timeZone: cal.timezone, price: cal.price },
        questions: cal.bookingQuestions.map((q) => ({ id: q.id, label: q.label, kind: q.kind, required: q.required, options: q.options, input_name: questionInputName(q) })),
        timeZone: tz,
        durationMinutes: length,
        days: slotDays(withLength(cal, length), tz, { days }),
      };
    },
    { readOnly: true },
  );

  tool(
    "get_booking_form_snippet",
    "A starting booking form in a page's own design for a calendar (docs/CUSTOM-PAGES.md \"Booking from your own design\"): <form data-asr-booking> with the time picker, contact inputs and the calendar's booking questions by input name, plus the booking.js tag. Style it and put it in a custom page (save_custom_page); booking.js books, shows errors and goes on to data-asr-redirect, the checkout (paid calendars) or [data-asr-success]. The plain booking page embed is <iframe src=\"<origin>/book/<id>?embed=1\">.",
    { ...subArg, calendar_id: z.uuid() },
    async ({ sub_account_id, calendar_id }) => {
      const cal = await bookingCalendar(sub_account_id, calendar_id);
      return { html: bookingFormSnippet(cal, ctx.origin), embedUrl: `${ctx.origin}/book/${cal.id}?embed=1`, bookingPage: `${(await ctx.audience(cal.subAccountId)).links}/book/${cal.id}` };
    },
    { readOnly: true },
  );
}
