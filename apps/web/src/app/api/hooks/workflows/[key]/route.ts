import { receiveInboundWebhook, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

const MAX_BODY = 64_000;

// Per-instance flood control: at most 120 requests a minute for one webhook.
const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 120;
}

const STATUS: Record<string, number> = { not_found: 404, no_contact: 422, too_large: 413 };

/** Reads JSON, a form post or query parameters (for apps that can only send a GET-style link as a POST). */
async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  const text = await request.text();
  if (text.length > MAX_BODY) throw new UserFacingError("The request is too large.", "too_large");
  const query = Object.fromEntries(new URL(request.url).searchParams);
  if (!text.trim()) return query;
  if (type.includes("application/x-www-form-urlencoded")) return { ...query, ...Object.fromEntries(new URLSearchParams(text)) };
  try {
    const body = JSON.parse(text) as unknown;
    // Some apps send a list with one record.
    const one = Array.isArray(body) && body.length === 1 ? body[0] : body;
    return one && typeof one === "object" && !Array.isArray(one) ? { ...query, ...(one as object) } : query;
  } catch {
    throw new UserFacingError("Send JSON (Content-Type: application/json) or a form post.", "bad_body");
  }
}

/**
 * An automation's "Inbound webhook" trigger (docs/AUTOMATIONS-MCP.md "Inbound webhook"). The key in the address is
 * the secret; the database finds the workflow by it, saves the contact and starts the run.
 */
export async function POST(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ error: "The request is too large." }, { status: 413 });
  if (tooMany(key)) return Response.json({ error: "Too many requests. Slow down and try again in a minute." }, { status: 429 });
  try {
    const body = await readBody(request);
    const result = await withService(getDatabase(), (tx) => receiveInboundWebhook(tx, key, body));
    return Response.json(
      result.reason === "off" ? { ok: true, started: false, message: "Received. The automation is off, so nothing started (the fields are shown in the builder)." } : { ok: true, started: result.enrolled },
    );
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: STATUS[error.code ?? ""] ?? 400 });
    console.error("inbound webhook failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "Something went wrong. Try again." }, { status: 500 });
  }
}

export function GET() {
  return Response.json({ error: "Send a POST request with JSON or a form." }, { status: 405, headers: { allow: "POST" } });
}
