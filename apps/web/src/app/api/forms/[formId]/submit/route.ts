import { formFileStore, formMailboxChecker, formPhoneChecker, formReview, FormValidationError, knownVisitor, leadPass, metaFormEvent, runFormAiCheck, submitForm, UserFacingError, verifyFormFixToken, withCheckoutHandoff } from "@asr/core";
import { getDatabase, withAnon, withService, type UserTx } from "@asr/db";
import { linkForRequest } from "@/lib/hosts";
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

/** Public endpoint for form submissions (hosted forms, embeds and page sections). */
/** Pop-ups and embeds in sandboxed pages call this cross-origin (lib/cors.ts). */
export const OPTIONS = corsPreflight;

export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const text = await request.text();
  if (text.length > 100_000) return Response.json({ error: "Too much data." }, { status: 413, headers: PUBLIC_CORS });
  let body: { values?: unknown; meta?: unknown; hp?: unknown; tracking?: unknown; review?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400, headers: PUBLIC_CORS });
  }
  // Bots fill the hidden field: pretend it worked.
  if (typeof body.hp === "string" && body.hp.trim()) return Response.json({ ok: true, successMessage: "Thank you!" }, { headers: PUBLIC_CORS });
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${formId}:${ip}`)) return Response.json({ error: "Too many submissions. Please try again later." }, { status: 429, headers: PUBLIC_CORS });

  const values = (body.values && typeof body.values === "object" ? body.values : {}) as Record<string, string | string[]>;
  const meta = (body.meta && typeof body.meta === "object" ? body.meta : {}) as Record<string, string>;
  try {
    // The agency's paid mailbox and phone checkers, if it switched them on (lead validation).
    const [mailbox, phone] = await Promise.all([
      withService(getDatabase(), (tx) => formMailboxChecker(tx, formId)).catch((error) => {
        console.warn("mailbox checker lookup failed", (error as Error).message);
        return null;
      }),
      withService(getDatabase(), (tx) => formPhoneChecker(tx, formId)).catch((error) => {
        console.warn("phone checker lookup failed", (error as Error).message);
        return null;
      }),
    ]);
    // The visitor's tracking: cookies first, gaps from the browser, IP and browser from the headers.
    const tracking = requestTracking(request, body.tracking);
    // "AI answer check": corrected answers go onto the same response (its signed fix token came back with them).
    const fix = verifyFormFixToken(body.review, formId);
    const save = (tx: UserTx) => submitForm(tx, formId, values, meta, { mailbox, phone }, tracking, formFileStore(), fix);
    const { contactId, subAccountId, aiReview, ...result } = await (fix ? withService(getDatabase(), save) : withAnon(getDatabase(), save));
    if (aiReview) {
      const verdict = await runFormAiCheck((fn) => withService(getDatabase(), fn), { ...aiReview, contactId, submissionId: fix });
      if (verdict?.status === "rejected") {
        const review = formReview(formId, verdict);
        return Response.json({ ok: false, error: review.message, ...(review.final ? {} : { errors: verdict.reasons }), review }, { status: 422, headers: PUBLIC_CORS });
      }
    }
    // On the account's own domain the next step (e.g. the checkout) stays on it (docs/FUNNELS.md "Checkout on your domain").
    // A checkout gets the signed hand-off: the buyer and the funnel's tracking carry over (docs/PAYMENTS.md).
    if (result.redirectUrl) result.redirectUrl = withCheckoutHandoff(await linkForRequest(result.redirectUrl, request.headers), contactId);
    // The person for the page's Pixel (advanced matching: hashes only, the same external_id as the Conversions API) and
    // the signed visitor key later relayed events carry (docs/FUNNELS.md "Meta events"). Never the details themselves.
    const known = await knownVisitor((fn) => withService(getDatabase(), fn), contactId, subAccountId).catch(() => null);
    // The Pixel's event, the same as the server's automatic one (the form's "Meta event"): null for the person's repeat
    // Lead in the same funnel, so the browser fires nothing either (docs/FORMS.md "Meta event"). Left out if not known.
    const event = await metaFormEvent((fn) => withService(getDatabase(), fn), formId, tracking.event_id).catch(() => undefined);
    // The event id the browser's Meta Pixel event uses (the same one is stored, for deduplication).
    return Response.json({ ok: true, ...result, ...(aiReview ? { pass: leadPass(contactId, subAccountId) } : {}), ...(event !== undefined ? { metaEvent: event } : {}), eventId: tracking.event_id, ...(known ?? {}) }, { headers: PUBLIC_CORS });
  } catch (error) {
    if (error instanceof FormValidationError) return Response.json({ errors: error.fieldErrors }, { status: 422, headers: PUBLIC_CORS });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400, headers: PUBLIC_CORS });
    console.error("form submit failed", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500, headers: PUBLIC_CORS });
  }
}
