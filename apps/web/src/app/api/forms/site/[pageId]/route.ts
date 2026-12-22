import { knownVisitorForPage, submitSiteForm, UserFacingError } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import { requestHost } from "@/lib/hosts";
import { frameRedirect } from "@/lib/pages-frame";
import { isPagesHost } from "@/lib/pages-origin";
import { siteHeaders } from "@/lib/site-html";
import { requestTracking } from "@/lib/tracker";

export const dynamic = "force-dynamic";

// Website pages run in a sandbox (an opaque origin), so script-sent forms are cross-origin.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };

// Basic per-instance flood control: at most 10 submissions per page per IP in 10 minutes.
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

/** Only https links or paths on the same site, so the form can't bounce visitors anywhere odd. */
function safeRedirect(value: string | undefined) {
  const v = (value ?? "").trim();
  if (/^\/(?!\/)[^\s\\]*$/.test(v)) return v;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

function thanks(message: string, status: number, pagesHost: boolean) {
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${status === 200 ? "Thank you" : "Please check the form"}</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;background:#f8fafc;color:#0f172a}main{max-width:420px;text-align:center}a{color:#4f46e5}</style></head>
<body><main><h1>${status === 200 ? "Thank you!" : "Almost there"}</h1><p>${escape(message)}</p><p><a href="javascript:history.back()">Go back</a></p></main></body></html>`;
  return new Response(body, { status, headers: siteHeaders({}, { pagesHost }) });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

/**
 * Leads from website pages: <form method="post" action="{{form_action}}">. Plain forms get a thank-you
 * page (or go to their "_redirect" field); script-sent forms (JSON, or Accept: application/json) get JSON.
 */
export async function POST(request: Request, { params }: { params: Promise<{ pageId: string }> }) {
  const { pageId } = await params;
  const type = request.headers.get("content-type") ?? "";
  const wantsJson = type.includes("application/json") || (request.headers.get("accept") ?? "").includes("application/json");
  // Posted inside the page's frame on the isolated pages host (docs/FUNNELS.md "The pages host").
  const pagesHost = isPagesHost(requestHost(request.headers));
  const reply = (status: number, message: string, redirect?: string | null) => {
    if (wantsJson) return Response.json(status === 200 ? { ok: true, message } : { error: message }, { status, headers: CORS });
    if (status === 200 && redirect && pagesHost) return new Response(frameRedirect(redirect), { headers: siteHeaders({}, { pagesHost }) });
    if (status === 200 && redirect) return new Response(null, { status: 303, headers: { location: redirect } });
    return thanks(message, status, pagesHost);
  };

  const raw: Record<string, string> = {};
  try {
    if (Number(request.headers.get("content-length") ?? 0) > 100_000) return reply(413, "Too much data.");
    if (type.includes("application/json")) {
      const text = await request.text();
      if (text.length > 100_000) return reply(413, "Too much data.");
      const body = JSON.parse(text) as unknown;
      if (body && typeof body === "object") for (const [k, v] of Object.entries(body)) if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") raw[k] = String(v);
    } else {
      const form = await request.formData();
      // Files are never accepted on public forms; only text answers are kept.
      for (const [k, v] of form.entries()) if (typeof v === "string") raw[k] = k in raw ? `${raw[k]}, ${v}` : v;
    }
  } catch {
    return reply(400, "We couldn't read the form. Please try again.");
  }

  const redirect = safeRedirect(raw._redirect);
  // Bots fill the hidden field: pretend it worked.
  if ((raw._hp ?? "").trim()) return reply(200, "We'll be in touch soon.", redirect);
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${pageId}:${ip}`)) return reply(429, "Too many submissions. Please try again later.");
  try {
    // The page's tracking inputs (added automatically), the cookies and the request's IP and browser.
    const tracking = requestTracking(request, raw);
    const contactId = await withAnon(getDatabase(), (tx) => submitSiteForm(tx, pageId, raw, tracking));
    // Script-sent forms also get the person for the page's Pixel (am: hashes only) and the signed visitor key (ak), for
    // asrTracking.identify(am, ak) (docs/FUNNELS.md "Meta events").
    if (wantsJson) {
      const known = await knownVisitorForPage((fn) => withService(getDatabase(), fn), pageId, contactId).catch(() => null);
      return Response.json({ ok: true, message: "We've got your details and will be in touch soon.", ...(known ?? {}) }, { headers: CORS });
    }
    return reply(200, "We've got your details and will be in touch soon.", redirect);
  } catch (error) {
    if (error instanceof UserFacingError) return reply(400, error.message);
    console.error("website form failed", error);
    return reply(500, "Something went wrong. Please try again.");
  }
}
