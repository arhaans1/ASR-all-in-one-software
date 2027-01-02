import { formMailboxChecker, formPhoneChecker, formReview, HeadlessValidationError, knownVisitor, leadPass, metaFormEvent, runFormAiCheck, submitHeadlessForm, UserFacingError, verifyFormFixToken, withCheckoutHandoff } from "@asr/core";
import { linkForRequest, requestHost } from "@/lib/hosts";
import { frameRedirect } from "@/lib/pages-frame";
import { isPagesHost } from "@/lib/pages-origin";
import { getDatabase, withAnon, withService, type UserTx } from "@asr/db";
import { siteHeaders } from "@/lib/site-html";
import { requestTracking } from "@/lib/tracker";
import { corsPreflight, PUBLIC_CORS } from "@/lib/cors";

export const dynamic = "force-dynamic";
// The AI answer check waits up to 8 seconds for its verdict (docs/FORMS.md "AI answer check").
export const maxDuration = 30;


// Basic per-instance flood control: at most 10 submissions per form per IP in 10 minutes.
const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 10;
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, lines: string[], status: number, pagesHost: boolean) {
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;background:#f8fafc;color:#0f172a}main{max-width:440px;text-align:center}a{color:#4f46e5}li{text-align:left}</style></head>
<body><main><h1>${escape(title)}</h1>${lines.map((l) => `<p>${escape(l)}</p>`).join("")}<p><a href="javascript:history.back()">Go back</a></p></main></body></html>`;
  return new Response(body, { status, headers: siteHeaders({}, { pagesHost }) });
}

export const OPTIONS = corsPreflight;

/**
 * Custom-designed forms posting into one of our forms (docs/CUSTOM-PAGES.md): <form data-asr-form="<id>">.
 * The forms script sends JSON ({ fields, tracking, meta, hp }) and gets JSON back; a plain HTML post
 * (no script) gets the form's redirect or a short thank-you page.
 */
export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const type = request.headers.get("content-type") ?? "";
  const json = type.includes("application/json") || type.includes("text/plain");
  // Posted inside the page's frame on the isolated pages host (docs/FUNNELS.md "The pages host").
  const pagesHost = isPagesHost(requestHost(request.headers));
  const reply = (status: number, data: Record<string, unknown>) => {
    if (json) return Response.json(data, { status, headers: PUBLIC_CORS });
    if (status === 200 && typeof data.redirectUrl === "string" && data.redirectUrl && pagesHost) return new Response(frameRedirect(data.redirectUrl), { headers: siteHeaders({}, { pagesHost }) });
    if (status === 200 && typeof data.redirectUrl === "string" && data.redirectUrl) return new Response(null, { status: 303, headers: { location: data.redirectUrl } });
    if (status === 200) return page("Thank you!", [String(data.successMessage || "We've got your details.")], 200, pagesHost);
    const errors = data.errors && typeof data.errors === "object" ? Object.entries(data.errors as Record<string, string>).map(([k, v]) => `${k}: ${v}`) : [];
    const final = (data.review as { final?: boolean } | undefined)?.final === true;
    return page(final ? "Thank you" : "Almost there", [String(data.error ?? "Please check the form."), ...errors], status, pagesHost);
  };

  let fields: Record<string, string | string[]> = {};
  let tracking: unknown = {};
  let meta: Record<string, string> = {};
  let hp = "";
  let reviewToken: unknown = null;
  try {
    if (Number(request.headers.get("content-length") ?? 0) > 100_000) return reply(413, { error: "Too much data." });
    if (json) {
      const text = await request.text();
      if (text.length > 100_000) return reply(413, { error: "Too much data." });
      const body = JSON.parse(text) as { fields?: unknown; tracking?: unknown; meta?: unknown; hp?: unknown; review?: unknown };
      reviewToken = body.review;
      if (body.fields && typeof body.fields === "object") {
        for (const [k, v] of Object.entries(body.fields as Record<string, unknown>)) {
          if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") fields[k] = String(v);
          else if (Array.isArray(v)) fields[k] = v.filter((x) => typeof x === "string").slice(0, 50) as string[];
        }
      }
      tracking = body.tracking ?? {};
      if (body.meta && typeof body.meta === "object") meta = Object.fromEntries(Object.entries(body.meta as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string>;
      hp = typeof body.hp === "string" ? body.hp : "";
    } else {
      const form = await request.formData();
      // Files are never accepted on public forms; only text answers are kept.
      for (const [k, v] of form.entries()) {
        if (typeof v !== "string") continue;
        const prev = fields[k];
        fields[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
      }
      // A plain post carries the tracking inputs the page added (or none).
      tracking = Object.fromEntries(Object.entries(fields).filter(([, v]) => typeof v === "string"));
      hp = typeof fields._hp === "string" ? fields._hp : "";
      if (request.headers.get("referer")) meta.page = request.headers.get("referer")!.slice(0, 300);
    }
  } catch {
    return reply(400, { error: "We couldn't read the form. Please try again." });
  }
  // Bots fill the hidden field: pretend it worked.
  if (hp.trim() || (typeof fields.company_website === "string" && fields.company_website.trim())) return reply(200, { ok: true, successMessage: "Thank you!" });
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${formId}:${ip}`)) return reply(429, { error: "Too many submissions. Please try again later." });

  try {
    const [mailbox, phone] = await Promise.all([
      withService(getDatabase(), (tx) => formMailboxChecker(tx, formId)).catch(() => null),
      withService(getDatabase(), (tx) => formPhoneChecker(tx, formId)).catch(() => null),
    ]);
    // The visitor's cookies (same-site only), gaps from what the page sent, IP and browser from the headers.
    const t = requestTracking(request, tracking);
    // "AI answer check": corrected answers go onto the same response (its signed fix token came back with them).
    const fix = verifyFormFixToken(reviewToken, formId);
    const save = (tx: UserTx) => submitHeadlessForm(tx, formId, fields, meta, { mailbox, phone }, t, fix);
    const { contactId, subAccountId, aiReview, reviewErrors, ...result } = await (fix ? withService(getDatabase(), save) : withAnon(getDatabase(), save));
    if (aiReview) {
      const verdict = await runFormAiCheck((fn) => withService(getDatabase(), fn), { ...aiReview, contactId, submissionId: fix });
      if (verdict?.status === "rejected") {
        const review = formReview(formId, verdict);
        return reply(422, { ok: false, error: review.message, ...(review.final ? {} : { errors: reviewErrors(verdict.reasons) }), review });
      }
    }
    if (result.redirectUrl) result.redirectUrl = withCheckoutHandoff(await linkForRequest(result.redirectUrl, request.headers), contactId);
    // am / ak: for asrTracking.identify(am, ak), the page's Pixel advanced matching (hashes only; docs/FUNNELS.md "Meta events").
    const known = await knownVisitor((fn) => withService(getDatabase(), fn), contactId, subAccountId).catch(() => null);
    // The Pixel's event, the same as the server's: null for the person's repeat Lead in the same funnel (no Pixel event).
    const event = await metaFormEvent((fn) => withService(getDatabase(), fn), formId, t.event_id).catch(() => undefined);
    return reply(200, { ok: true, ...result, ...(aiReview ? { pass: leadPass(contactId, subAccountId) } : {}), ...(event !== undefined ? { metaEvent: event } : {}), eventId: t.event_id, ...(known ?? {}) });
  } catch (error) {
    if (error instanceof HeadlessValidationError) return reply(422, { error: error.message, errors: error.fieldErrors });
    if (error instanceof UserFacingError) return reply(400, { error: error.message });
    console.error("headless form submit failed", error);
    return reply(500, { error: "Something went wrong. Please try again." });
  }
}
