import { createHash } from "node:crypto";

/**
 * Meta Conversions API: sending server events to a dataset (pixel). One event per call, as Meta
 * recommends for clean error reporting. The access token travels in the JSON body (never in the
 * URL, so it can't end up in access logs) and is never logged or returned: errors are reduced to
 * Meta's message and code, with anything token-shaped masked.
 */

export const META_PARTNER_AGENT = "asr-all-in-one";
const GRAPH_HOST = "graph.facebook.com";

export function graphVersion(env: Record<string, string | undefined> = process.env) {
  const v = env.META_GRAPH_VERSION ?? "";
  return /^v\d{2}\.\d$/.test(v) ? v : "v27.0";
}

/** The events endpoint for a pixel. The host is fixed; only digits are accepted as the pixel id. */
export function capiEndpoint(pixelId: string, env: Record<string, string | undefined> = process.env) {
  if (!/^[0-9]{5,20}$/.test(pixelId)) throw new Error("invalid pixel id");
  return `https://${GRAPH_HOST}/${graphVersion(env)}/${pixelId}/events`;
}

export type CapiServerEvent = {
  event_name: string;
  event_time: number;
  action_source: "website" | "email" | "app" | "phone_call" | "chat" | "physical_store" | "system_generated" | "business_messaging" | "other";
  event_id?: string;
  event_source_url?: string;
  user_data: Record<string, unknown>;
  custom_data?: Record<string, unknown>;
};

export type CapiResult =
  | { ok: true; status: number; eventsReceived: number; fbtraceId: string | null; messages: string[] }
  | { ok: false; status: number; error: string; code: number | null; subcode: number | null; fbtraceId: string | null; retryable: boolean };

export type CapiDeps = { fetch?: typeof fetch; timeoutMs?: number; env?: Record<string, string | undefined> };

/** Removes anything that looks like a token from text we keep or show. */
export function maskSecrets(text: string, token?: string) {
  let out = text;
  if (token && token.length >= 8) out = out.split(token).join("[token]");
  return out.replace(/\bEA[A-Za-z0-9]{20,}\b/g, "[token]").replace(/access_token=[^&\s"]+/g, "access_token=[token]").slice(0, 500);
}

/**
 * Sends one event. `testEventCode` routes it to Events Manager → Test events (it still counts in
 * production, as Meta notes).
 */
export async function sendCapiEvent(
  input: { pixelId: string; token: string; event: CapiServerEvent; testEventCode?: string | null },
  deps: CapiDeps = {},
): Promise<CapiResult> {
  const doFetch = deps.fetch ?? fetch;
  const url = capiEndpoint(input.pixelId, deps.env);
  const body: Record<string, unknown> = { data: [input.event], partner_agent: META_PARTNER_AGENT, access_token: input.token };
  if (input.testEventCode) body.test_event_code = input.testEventCode;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 10_000);
  try {
    const res = await doFetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal, redirect: "error" });
    const text = await res.text().catch(() => "");
    let json: { events_received?: number; messages?: string[]; fbtrace_id?: string; error?: { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string; error_user_msg?: string } } = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (res.ok && !json.error) {
      return { ok: true, status: res.status, eventsReceived: Number(json.events_received ?? 0), fbtraceId: json.fbtrace_id ?? null, messages: (json.messages ?? []).map((m) => maskSecrets(String(m), input.token)) };
    }
    const e = json.error ?? {};
    const message = maskSecrets(e.error_user_msg || e.message || `Meta answered ${res.status}`, input.token);
    return { ok: false, status: res.status, error: message, code: e.code ?? null, subcode: e.error_subcode ?? null, fbtraceId: e.fbtrace_id ?? json.fbtrace_id ?? null, retryable: res.status >= 500 || res.status === 429 || e.code === 1 || e.code === 2 || e.code === 4 || e.code === 17 || e.code === 613 };
  } catch (error) {
    const aborted = (error as { name?: string }).name === "AbortError";
    return { ok: false, status: 0, error: aborted ? "Meta didn't answer within 10 seconds." : "Couldn't reach Meta.", code: null, subcode: null, fbtraceId: null, retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

/** A harmless event for "Send test event": a PageView from the app, sent with the dataset's test event code. */
export function testCapiEvent(now = new Date(), url = "https://example.com/asr-test"): CapiServerEvent {
  return {
    event_name: "PageView",
    event_time: Math.floor(now.getTime() / 1000),
    action_source: "website",
    event_id: `asr-test-${now.getTime()}`,
    event_source_url: url,
    // A fixed, anonymous visitor: Meta needs some customer information, and this matches nobody.
    user_data: { client_user_agent: "ASR All-in-One test event", client_ip_address: "203.0.113.10", external_id: [createHash("sha256").update("asr-test-visitor").digest("hex")] },
  };
}
