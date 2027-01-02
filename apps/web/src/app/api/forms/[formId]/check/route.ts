import { checkFormField, checkHeadlessField, getPublicForm } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { corsPreflight, PUBLIC_CORS } from "@/lib/cors";

export const dynamic = "force-dynamic";


export const OPTIONS = corsPreflight;

// Per-instance limit: 30 field checks per form per IP in 10 minutes.
const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 30;
}

/**
 * Lead validation as a visitor leaves an email or phone field (docs/FORMS.md "Lead validation"):
 * the syntax, throwaway-domain and mail-server checks. Submitting checks everything again. Built-in forms
 * send the field id; custom forms (docs/CUSTOM-PAGES.md) send the input's `name`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const text = await request.text();
  if (text.length > 2_000) return Response.json({ error: "Too much data." }, { status: 413 });
  let body: { fieldId?: unknown; name?: unknown; value?: unknown; country?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  if ((typeof body.fieldId !== "string" && typeof body.name !== "string") || typeof body.value !== "string") return Response.json({ error: "Invalid request." }, { status: 400, headers: PUBLIC_CORS });
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${formId}:${ip}`)) return Response.json({ error: "Too many checks." }, { status: 429, headers: PUBLIC_CORS });
  try {
    const form = /^[0-9a-f-]{36}$/i.test(formId) ? await withAnon(getDatabase(), (tx) => getPublicForm(tx, formId)) : null;
    if (!form) return Response.json({ error: "Form not found." }, { status: 404, headers: PUBLIC_CORS });
    // Custom forms ask once, at submit, whether to say "Your application is being reviewed…" (forms.js).
    if (body.name === "" && !body.value) return Response.json({ ok: true, review: form.settings.aiCheck.enabled }, { headers: PUBLIC_CORS });
    const result = typeof body.fieldId === "string" ? await checkFormField(form, body.fieldId, body.value, body.country) : await checkHeadlessField(form, String(body.name), body.value, body.country);
    return Response.json(result, { headers: PUBLIC_CORS });
  } catch (error) {
    console.error("form field check failed", error);
    return Response.json({ error: "Check failed." }, { status: 500, headers: PUBLIC_CORS });
  }
}
