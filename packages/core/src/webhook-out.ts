/**
 * Outbound webhooks from automations: POSTs JSON to a client's own https endpoint (Zapier, Make,
 * their server). Only public addresses: hosts that resolve to private, loopback, link-local or
 * cloud-metadata ranges are refused, and redirects aren't followed, so a workflow can't be used to
 * reach our own network. Optional HMAC signature so the receiver can check the sender.
 */
import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { withTimeout } from "./timeout";
import { type CUSTOM_WEBHOOK_METHODS, isReservedHeader } from "./workflow-schema";

export type Lookup = (host: string) => Promise<string[]>;
const defaultLookup: Lookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

function ipv4Private(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** True for addresses a webhook must never reach. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return ipv4Private(ip);
  if (v === 6) {
    const x = ip.toLowerCase();
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return ipv4Private(mapped[1]!);
    // The same in hex, which is how URL writes them (::ffff:7f00:1), and NAT64 (64:ff9b::7f00:1).
    const hex = x.match(/^(?:::ffff|64:ff9b:):([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const [hi, lo] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)];
      return ipv4Private([hi >> 8, hi & 255, lo >> 8, lo & 255].join("."));
    }
    return x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x);
  }
  return true; // not an IP at all: refuse
}

/** Checks the address is https and resolves only to public IPs. Returns an error message, or null. */
export async function checkWebhookUrl(raw: string, lookup: Lookup = defaultLookup): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Not a valid address";
  }
  if (url.protocol !== "https:") return "Only https:// addresses are allowed";
  if (url.username || url.password) return "Addresses with a user name or password aren't allowed";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "That address isn't public";
  let ips: string[];
  try {
    ips = isIP(host) ? [host] : await lookup(host);
  } catch {
    return "The address doesn't resolve";
  }
  if (!ips.length || ips.some(isPrivateAddress)) return "That address isn't public";
  return null;
}

export const signWebhook = (secret: string, timestamp: string, body: string) => `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

export type WebhookResult = { ok: true; status: number } | { ok: false; error: string };

/** How long a webhook may take in all: looking the address up, connecting and reading the answer. */
const WEBHOOK_TIMEOUT_MS = 10_000;

/** The time one webhook has left: `limit` stops waiting for a step of it when that's over, `signal` stops the request. */
function webhookClock(ms: number = WEBHOOK_TIMEOUT_MS) {
  const until = Date.now() + ms;
  const left = () => Math.max(1, until - Date.now());
  return {
    limit: <T>(work: Promise<T>) => withTimeout(work, left()),
    signal: () => AbortSignal.timeout(left()),
    late: `No answer within ${Math.round(ms / 1000)} seconds`,
  };
}

/** Sends one webhook (10 s for everything, no redirects). Never throws. */
export async function sendWebhook(urlStr: string, payload: unknown, secret: string, deps: { fetch?: typeof fetch; lookup?: Lookup; now?: () => Date; timeoutMs?: number } = {}): Promise<WebhookResult> {
  const clock = webhookClock(deps.timeoutMs);
  const problem = await clock.limit(checkWebhookUrl(urlStr, deps.lookup)).catch(() => clock.late);
  if (problem) return { ok: false, error: problem };
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor((deps.now?.() ?? new Date()).getTime() / 1000));
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "ASR-All-in-One-Webhook/1.0", "X-ASR-Timestamp": timestamp };
  if (secret) headers["X-ASR-Signature"] = signWebhook(secret, timestamp, body);
  try {
    const res = await clock.limit((deps.fetch ?? fetch)(urlStr, { method: "POST", headers, body, redirect: "manual", signal: clock.signal() }));
    res.body?.cancel().catch(() => {}); // only the status counts: don't keep the connection for the rest
    return res.status >= 200 && res.status < 300 ? { ok: true, status: res.status } : { ok: false, error: `HTTP ${res.status}` };
  } catch (error) {
    const name = (error as Error).name;
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? clock.late : "Couldn't connect" };
  }
}

export type CustomWebhookRequest = {
  method: (typeof CUSTOM_WEBHOOK_METHODS)[number];
  url: string;
  headers: { key: string; value: string }[];
  /** Ignored for GET. */
  body: string;
  contentType: "json" | "form" | "text";
};
export type CustomWebhookResult =
  | { ok: true; status: number; response: Record<string, string> }
  | { ok: false; error: string; status: number; response: Record<string, string> };

const CONTENT_TYPES = { json: "application/json", form: "application/x-www-form-urlencoded", text: "text/plain; charset=utf-8" } as const;
const MAX_RESPONSE_BYTES = 64 * 1024;

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const all = new Uint8Array(Math.min(total, max));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, Math.max(0, all.length - at));
    all.set(part, at);
    at += part.length;
  }
  return new TextDecoder().decode(all);
}

const keyPart = (k: string) => k.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "_";

/**
 * A response body as merge-field values: JSON objects and arrays become dotted keys in lower case
 * (`{"Data":{"items":[{"id":7}]}}` → `data.items.0.id` = "7", and `data` / `data.items` hold the JSON text), at most 5
 * levels and 200 keys, each value cut to 1,000 characters. Anything else (plain text, a bare number) is `body`.
 */
export function flattenResponse(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let data: unknown;
  try {
    data = text.trim() ? JSON.parse(text) : "";
  } catch {
    data = text;
  }
  if (data === null || typeof data !== "object") {
    out.body = String(data ?? "").slice(0, 1000);
    return out;
  }
  let count = 0;
  const walk = (value: unknown, path: string, depth: number) => {
    if (count >= 200) return;
    if (value !== null && typeof value === "object") {
      if (path) {
        out[path] = JSON.stringify(value).slice(0, 1000);
        count++;
      }
      if (depth >= 5) return;
      const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
      for (const [k, v] of entries) walk(v, path ? `${path}.${keyPart(k)}` : keyPart(k), depth + 1);
      return;
    }
    if (!path) return;
    out[path] = value === null ? "" : String(value).slice(0, 1000);
    count++;
  };
  walk(data, "", 0);
  return out;
}

/**
 * "Custom webhook" automation step: any method, the client's headers and body, to a public https address (the same
 * checks as sendWebhook: no private addresses, no redirects, 10 s). Reads up to 64 KB of the answer and returns it
 * flattened (flattenResponse) with `http_status` (0 when there was no answer). Never throws.
 */
export async function sendCustomWebhook(req: CustomWebhookRequest, deps: { fetch?: typeof fetch; lookup?: Lookup; timeoutMs?: number } = {}): Promise<CustomWebhookResult> {
  const clock = webhookClock(deps.timeoutMs);
  const problem = await clock.limit(checkWebhookUrl(req.url, deps.lookup)).catch(() => clock.late);
  if (problem) return { ok: false, error: problem, status: 0, response: { http_status: "0" } };
  const headers: Record<string, string> = { "User-Agent": "ASR-All-in-One-Webhook/1.0", Accept: "application/json, text/plain;q=0.9, */*;q=0.5" };
  const withBody = req.method !== "GET" && req.body !== "";
  if (withBody) headers["Content-Type"] = CONTENT_TYPES[req.contentType];
  for (const h of req.headers) {
    const key = h.key.trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(key) || isReservedHeader(key)) continue;
    // Replace a default of the same name, whatever its case.
    for (const k of Object.keys(headers)) if (k.toLowerCase() === key.toLowerCase()) delete headers[k];
    headers[key] = h.value.replace(/[\r\n]+/g, " ").trim();
  }
  try {
    const res = await clock.limit((deps.fetch ?? fetch)(req.url, { method: req.method, headers, body: withBody ? req.body : undefined, redirect: "manual", signal: clock.signal() }));
    const text = await readCapped(res, MAX_RESPONSE_BYTES).catch(() => "");
    const response = { ...flattenResponse(text), http_status: String(res.status) };
    return res.status >= 200 && res.status < 300 ? { ok: true, status: res.status, response } : { ok: false, error: `HTTP ${res.status}`, status: res.status, response };
  } catch (error) {
    const name = (error as Error).name;
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? clock.late : "Couldn't connect", status: 0, response: { http_status: "0" } };
  }
}
