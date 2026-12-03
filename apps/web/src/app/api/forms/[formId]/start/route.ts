import { FormValidationError, saveFormLead, UserFacingError } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { corsPreflight, PUBLIC_CORS } from "@/lib/cors";

export const dynamic = "force-dynamic";

// Per-instance limit: 10 first-step saves per form per IP in 10 minutes.
const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 10;
}

/**
 * Two-step forms (docs/FORMS.md "Save the lead after the first step"): the visitor finished the
 * first step, so the contact is saved now and "Started a form" automations run.
 */
/** Pop-ups and embeds in sandboxed pages call this cross-origin (lib/cors.ts). */
export const OPTIONS = corsPreflight;

export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const text = await request.text();
  if (text.length > 50_000) return Response.json({ error: "Too much data." }, { status: 413, headers: PUBLIC_CORS });
  let body: { values?: unknown; hp?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400, headers: PUBLIC_CORS });
  }
  // Bots fill the hidden field: pretend it worked.
  if (typeof body.hp === "string" && body.hp.trim()) return Response.json({ ok: true }, { headers: PUBLIC_CORS });
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${formId}:${ip}`)) return Response.json({ error: "Too many requests." }, { status: 429, headers: PUBLIC_CORS });
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return Response.json({ error: "Form not found." }, { status: 404, headers: PUBLIC_CORS });

  const values = (body.values && typeof body.values === "object" ? body.values : {}) as Record<string, string | string[]>;
  try {
    const saved = await withAnon(getDatabase(), (tx) => saveFormLead(tx, formId, values));
    return Response.json({ ok: true, saved }, { headers: PUBLIC_CORS });
  } catch (error) {
    if (error instanceof FormValidationError) return Response.json({ errors: error.fieldErrors }, { status: 422, headers: PUBLIC_CORS });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400, headers: PUBLIC_CORS });
    console.error("form first-step save failed", error);
    return Response.json({ error: "Something went wrong." }, { status: 500, headers: PUBLIC_CORS });
  }
}
