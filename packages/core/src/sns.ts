/**
 * Amazon SNS HTTP(S) messages (SES events arrive this way). Every message is checked against the
 * SNS signing certificate before anything is trusted:
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 */
import { createVerify } from "node:crypto";

export type SnsMessage = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation" | string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
};

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

/** True for an https URL on an SNS endpoint (signing certificates and subscription links). */
export function isSnsUrl(url: string | undefined, pathEnd?: string) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && SNS_HOST.test(u.hostname) && !u.username && !u.password && (!pathEnd || u.pathname.endsWith(pathEnd));
  } catch {
    return false;
  }
}

export function snsStringToSign(m: SnsMessage) {
  const keys =
    m.Type === "Notification"
      ? ["Message", "MessageId", ...(m.Subject !== undefined ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.map((k) => `${k}\n${(m as Record<string, string | undefined>)[k] ?? ""}\n`).join("");
}

const certCache = new Map<string, string>();
async function fetchCert(url: string) {
  const hit = certCache.get(url);
  if (hit) return hit;
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`certificate ${res.status}`);
  const pem = await res.text();
  if (!pem.includes("BEGIN CERTIFICATE")) throw new Error("not a certificate");
  if (certCache.size > 20) certCache.clear();
  certCache.set(url, pem);
  return pem;
}

export function parseSnsMessage(raw: string): SnsMessage | null {
  try {
    const m = JSON.parse(raw) as SnsMessage;
    if (!m || typeof m !== "object" || typeof m.Type !== "string" || typeof m.Signature !== "string" || typeof m.TopicArn !== "string" || typeof m.Message !== "string") return null;
    return m;
  } catch {
    return null;
  }
}

/** Checks the signature, the certificate's origin and the message age (≤ 1 day). */
export async function verifySnsMessage(m: SnsMessage, opts: { getCert?: (url: string) => Promise<string>; now?: () => Date } = {}): Promise<boolean> {
  if (!isSnsUrl(m.SigningCertURL, ".pem")) return false;
  if (m.SignatureVersion !== "1" && m.SignatureVersion !== "2") return false;
  const ts = Date.parse(m.Timestamp);
  const now = (opts.now ?? (() => new Date()))().getTime();
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 24 * 3_600_000) return false;
  try {
    const cert = await (opts.getCert ?? fetchCert)(m.SigningCertURL);
    return createVerify(m.SignatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1")
      .update(snsStringToSign(m), "utf8")
      .verify(cert, m.Signature, "base64");
  } catch {
    return false;
  }
}
