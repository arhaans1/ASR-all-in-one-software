/**
 * Outbound webhooks from automations: POSTs JSON to a client's own https endpoint (Zapier, Make,
 * their server). Only public addresses: hosts that resolve to private, loopback, link-local or
 * cloud-metadata ranges are refused, and redirects aren't followed, so a workflow can't be used to
 * reach our own network. Optional HMAC signature so the receiver can check the sender.
 */
import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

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

/** Sends one webhook (10 s timeout, no redirects). Never throws. */
export async function sendWebhook(urlStr: string, payload: unknown, secret: string, deps: { fetch?: typeof fetch; lookup?: Lookup; now?: () => Date } = {}): Promise<WebhookResult> {
  const problem = await checkWebhookUrl(urlStr, deps.lookup);
  if (problem) return { ok: false, error: problem };
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor((deps.now?.() ?? new Date()).getTime() / 1000));
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "ASR-All-in-One-Webhook/1.0", "X-ASR-Timestamp": timestamp };
  if (secret) headers["X-ASR-Signature"] = signWebhook(secret, timestamp, body);
  try {
    const res = await (deps.fetch ?? fetch)(urlStr, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(10_000) });
    return res.status >= 200 && res.status < 300 ? { ok: true, status: res.status } : { ok: false, error: `HTTP ${res.status}` };
  } catch (error) {
    const name = (error as Error).name;
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "No answer within 10 seconds" : "Couldn't connect" };
  }
}
