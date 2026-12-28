import { registrableDomain, type DomainSsl, type DomainStatus } from "./domains";

// Clients' domains: what a certificate attempt that didn't work means, in plain words, and when to try again
// (docs/FUNNELS.md "Connecting a domain"). No network or database here: vercel-domains.ts does the asking.

/** What opening https://<domain>/ showed: ready is a valid certificate and an answer from our host. */
export type HttpsState = "ready" | "bad_certificate" | "unreachable" | "wrong_host";

/** Waits after attempts 1 to 5 (minutes); a sixth failed attempt is a problem someone has to look at. */
const RETRY_MINUTES = [2, 5, 15, 30, 60];
export const SSL_MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
/** "Try again now" pressed again within this long doesn't ask for another certificate. */
export const SSL_FORCE_GUARD_MS = 45_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** "Try again now" was already used (or the certificate asked for) within the last moments. */
export const sslJustTried = (d: { sslLastAttemptAt?: Date | null }, now = Date.now()) => !!d.sslLastAttemptAt && now - d.sslLastAttemptAt.getTime() <= SSL_FORCE_GUARD_MS;

export const NO_SSL: DomainSsl = { attempts: 0, lastAttemptAt: null, nextRetryAt: null, lastError: null };

/** Marks a lastError where the certificate was issued but the address doesn't open yet: no need to ask for another one. */
const LIVE_CHECK = "live_check: ";
export const certificateIssued = (lastError: string | null) => !!lastError?.startsWith(LIVE_CHECK);

export type CertProblem = "caa" | "rate_limit" | "proxy" | "dns" | "access" | "other";
export type CertResult = { ok: true } | { ok: false; problem: CertProblem; /** Raw, for us. */ error: string; /** The host said when to come back. */ retryAfterMs?: number };

/** Sorts Vercel's certificate errors (POST /v8/certs) by what someone can do about them. */
export function certProblem(httpStatus: number, code: string, message: string): CertProblem {
  const text = `${code} ${message}`.toLowerCase();
  if (/\bcaa\b|_caa_/.test(text)) return "caa";
  if (httpStatus === 429 || /rate.?limit|too.?many/.test(text)) return "rate_limit";
  if (httpStatus === 449 || /http-01|cloudflare|proxy|proxied|unauthorized_request_error/.test(text)) return "proxy";
  if (/nxdomain|servfail|dns|propagat|not_verified|txt_record|no such host/.test(text)) return "dns";
  if (httpStatus === 401 || httpStatus === 402 || httpStatus === 403) return "access";
  return "other";
}

/** What's wrong and what to do, for people who don't know what a certificate is. */
function explain(problem: CertProblem, hostname: string): string {
  const root = registrableDomain(hostname);
  switch (problem) {
    case "caa":
      return `A security setting on ${root} (a "CAA record") blocks our free SSL certificate provider. Where you manage DNS for ${root}, add a CAA record with name @, flag 0, tag issue and value letsencrypt.org.`;
    case "rate_limit":
      return "The certificate provider is limiting new requests for this domain right now. Nothing is wrong with your setup.";
    case "proxy":
      return `Another service, such as Cloudflare's proxy, sits in front of ${hostname} and blocks the certificate check. In Cloudflare's DNS settings, click the orange cloud next to this record so it turns grey ("DNS only").`;
    case "dns":
      return `The certificate provider can't see the new DNS record for ${hostname} yet. Check that the record is saved and that there are no other A, AAAA or CNAME records with the same name. DNS changes can take up to 24 hours to reach everyone.`;
    case "access":
      return "Our hosting service didn't accept the certificate request. This is on our side: please contact support if it doesn't clear up.";
    default:
      return `The certificate provider couldn't issue a certificate for ${hostname}. Check that its DNS has only the records we asked for: remove any old A, AAAA or CNAME records with the same name.`;
  }
}

function explainLive(https: Exclude<HttpsState, "ready">, cloudflare: boolean, hostname: string): string {
  if (cloudflare) return explain("proxy", hostname);
  if (https === "wrong_host") return `${hostname} still opens your old website from some places while the DNS change spreads. Remove any old A, AAAA or CNAME records with the same name; the rest can take up to 24 hours.`;
  return `${hostname} doesn't open securely yet. Check that its DNS has only the records we asked for: remove any old A, AAAA or CNAME records with the same name.`;
}

export type SslAttempt = {
  hostname: string;
  /** The domain before this check. */
  status: DomainStatus;
  ssl: DomainSsl;
  https: Exclude<HttpsState, "ready">;
  cloudflare: boolean;
  /** Null: the certificate was already issued, so none was asked for. */
  cert: CertResult | null;
  /** Pressed before the next automatic attempt was due. */
  early: boolean;
  now: Date;
};

/** The sentence for people about an attempt that didn't work; null when a certificate is simply on its way. */
export function sslProblem(a: Pick<SslAttempt, "hostname" | "https" | "cloudflare" | "cert">): string | null {
  // An answer through Cloudflare's proxy explains any vaguer error.
  if (a.cert && !a.cert.ok) return explain(a.cloudflare && (a.cert.problem === "other" || a.cert.problem === "dns") ? "proxy" : a.cert.problem, a.hostname);
  return a.cloudflare || a.https === "wrong_host" ? explainLive(a.https, a.cloudflare, a.hostname) : null;
}

/** After an attempt that didn't make the domain live: keep trying (and when), or a problem for someone to look at. */
export function afterAttempt(a: SslAttempt, issuingDetail: string): { status: "issuing_ssl" | "error"; detail: string; ssl: DomainSsl } {
  const prev = a.ssl;
  const now = a.now.getTime();
  const failed = a.cert && !a.cert.ok ? a.cert : null;
  // Pressing the button early doesn't use up the automatic attempts; on a domain with a problem it starts them again.
  const attempts = !a.early ? Math.min(prev.attempts + 1, SSL_MAX_ATTEMPTS) : a.status === "error" ? 1 : Math.max(prev.attempts, 1);
  const lastError = failed ? `${failed.problem}: ${failed.error}` : `${LIVE_CHECK}${a.https}`;
  const hard = failed?.problem === "caa";
  const said = sslProblem(a);
  const ssl = (retryMs: number): DomainSsl => ({ attempts, lastAttemptAt: a.now, nextRetryAt: new Date(now + Math.min(Math.max(retryMs, failed?.retryAfterMs ?? 0), DAY)), lastError });
  if (hard || attempts >= SSL_MAX_ATTEMPTS) {
    const problem = said ?? explainLive(a.https, a.cloudflare, a.hostname);
    // Still looked at daily, or hourly when only DNS has to finish spreading (that asks for no certificate).
    return { status: "error", detail: `${problem} ${failed?.problem === "rate_limit" || failed?.problem === "access" ? `We try again once a day, or press "Try again now" later.` : `Then press "Try again now".`}`, ssl: ssl(!failed && a.https !== "bad_certificate" ? 60 * MINUTE : DAY) };
  }
  const planned = a.early && a.status === "issuing_ssl" ? prev.nextRetryAt?.getTime() : undefined;
  const wait = planned && planned > now ? planned - now : RETRY_MINUTES[attempts - 1]! * MINUTE;
  return { status: "issuing_ssl", detail: said ? `DNS is verified, but the domain isn't live yet. ${said} We keep trying automatically.` : issuingDetail, ssl: ssl(wait) };
}
