import { formFileStore, getPublicForm, startFormUpload, UserFacingError } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { corsPreflight, PUBLIC_CORS } from "@/lib/cors";
import { tooManyEvents } from "@/lib/track-event";

export const dynamic = "force-dynamic";

/** Pop-ups and embeds in sandboxed pages call this cross-origin (lib/cors.ts). */
export const OPTIONS = corsPreflight;

/**
 * A "File upload" question's file (docs/FORMS.md "File upload"): for a published form whose question takes a file,
 * a one-time address the browser sends the file to (straight to Storage) and the signed token it keeps as the answer.
 * The file is checked by its bytes when the form is sent (packages/core/src/form-files.ts). At most 10 a minute per IP
 * and 300 per form (per instance).
 */
export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const text = await request.text();
  if (text.length > 2000) return Response.json({ error: "Invalid request." }, { status: 400, headers: PUBLIC_CORS });
  let body: { fieldId?: unknown; name?: unknown; size?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400, headers: PUBLIC_CORS });
  }
  if (typeof body.fieldId !== "string" || typeof body.name !== "string" || typeof body.size !== "number") {
    return Response.json({ error: "Invalid request." }, { status: 400, headers: PUBLIC_CORS });
  }
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooManyEvents(`form-upload-ip:${ip}`, 10) || tooManyEvents(`form-upload:${formId}`, 300)) {
    return Response.json({ error: "Too many files. Please wait a minute and try again." }, { status: 429, headers: PUBLIC_CORS });
  }
  try {
    const form = await withAnon(getDatabase(), (tx) => getPublicForm(tx, formId));
    const upload = await startFormUpload(form, body.fieldId, body.name, body.size, formFileStore());
    return Response.json(upload, { headers: { ...PUBLIC_CORS, "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400, headers: PUBLIC_CORS });
    console.error("form upload start failed", error);
    return Response.json({ error: "The file couldn't be uploaded. Please try again." }, { status: 500, headers: PUBLIC_CORS });
  }
}
