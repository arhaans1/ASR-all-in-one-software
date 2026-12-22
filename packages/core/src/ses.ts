/**
 * Amazon SES (v2 API) for the built-in email service: domain identities with Easy DKIM, custom
 * MAIL FROM, and sending. Credentials come from AWS_SES_ACCESS_KEY_ID / AWS_SES_SECRET_ACCESS_KEY /
 * AWS_SES_REGION (never stored in the database). Requests are signed with SigV4 (aws4fetch).
 */
import { AwsClient } from "aws4fetch";

export type SesConfig = {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  configurationSet: string | null;
  /** SES tenants per client account (AWS_SES_TENANTS=on): each account's mail goes through its own tenant. */
  tenants?: boolean;
  /** The AWS account id for resource ARNs (AWS_SES_ACCOUNT_ID, else looked up once with STS). */
  accountId?: string | null;
};

export function sesConfig(): SesConfig | null {
  const accessKeyId = process.env.AWS_SES_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SES_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey) return null;
  return {
    accessKeyId,
    secretAccessKey,
    region: process.env.AWS_SES_REGION?.trim() || "ap-south-1",
    configurationSet: process.env.AWS_SES_CONFIGURATION_SET?.trim() || null,
    tenants: /^(on|true|1)$/i.test(process.env.AWS_SES_TENANTS?.trim() ?? ""),
    accountId: process.env.AWS_SES_ACCOUNT_ID?.trim() || null,
  };
}

/** The shared domain for sub-accounts without their own (an SES-verified domain or a subdomain of one). */
export const sharedEmailDomain = () => (process.env.EMAIL_SHARED_DOMAIN ?? "mail.asrmediapro.com").trim().toLowerCase();

export class SesError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "SesError";
  }
}

export type SesMessage = {
  from: string;
  to: string;
  /** Copies (Cc shown to everyone, Bcc not). */
  cc?: string[];
  bcc?: string[];
  replyTo?: string | null;
  subject: string;
  text: string;
  html?: string | null;
  headers?: Record<string, string>;
  /** SES message tags (letters, digits, _ and - only). */
  tags?: Record<string, string>;
  configurationSet?: string | null;
  attachments?: { filename: string; contentType: string; content: Buffer }[];
  /** Send through this SES tenant (its identity and configuration set must be associated with it). */
  tenant?: string | null;
};

export type SesIdentity = { verified: boolean; dkimStatus: string; dkimTokens: string[]; mailFromDomain: string | null; mailFromStatus: string | null };

export type SesApi = {
  createDomain(domain: string): Promise<{ dkimTokens: string[] }>;
  setMailFrom(domain: string, mailFromDomain: string): Promise<void>;
  getDomain(domain: string): Promise<SesIdentity | null>;
  deleteDomain(domain: string): Promise<void>;
  send(m: SesMessage): Promise<{ messageId: string }>;
  /** Creates the tenant if needed and associates these resources with it (existing ones are fine). */
  ensureTenant?(name: string, resourceArns: string[], tags?: Record<string, string>): Promise<void>;
  /** The ARN of a domain identity or configuration set in this SES account. */
  resourceArn?(kind: "identity" | "configuration-set", name: string): Promise<string>;
};

/** The tenant name for a client account (letters, digits, - and _; at most 64). */
export const sesTenantName = (subAccountId: string) => `sa-${subAccountId}`;

type IdentityResponse = {
  VerifiedForSendingStatus?: boolean;
  DkimAttributes?: { Status?: string; Tokens?: string[] };
  MailFromAttributes?: { MailFromDomain?: string; MailFromDomainStatus?: string };
};

const TAG_VALUE = /[^A-Za-z0-9_\-.@]/g;

export function sesApi(cfg: SesConfig, f: typeof fetch = fetch): SesApi {
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: "ses" });
  const base = `https://email.${cfg.region}.amazonaws.com/v2/email`;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const req = await aws.sign(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await f(req, { signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    if (!res.ok) {
      let message = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as { message?: string; Message?: string };
        message = j.message ?? j.Message ?? message;
      } catch {
        /* not JSON */
      }
      const code = res.headers.get("x-amzn-errortype")?.split(":")[0] ?? null;
      throw new SesError(message || `SES error ${res.status}`, res.status, code);
    }
    return text ? (JSON.parse(text) as T) : null;
  }

  const enc = encodeURIComponent;
  let accountId: Promise<string> | null = cfg.accountId ? Promise.resolve(cfg.accountId) : null;
  // GetCallerIdentity needs no IAM permission; it tells us the account id for ARNs.
  const lookupAccount = async () => {
    const sts = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: "sts" });
    const req = await sts.sign(`https://sts.${cfg.region}.amazonaws.com/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "Action=GetCallerIdentity&Version=2011-06-15",
    });
    const res = await f(req, { signal: AbortSignal.timeout(15_000) });
    const id = /<Account>(\d{12})<\/Account>/.exec(await res.text())?.[1];
    if (!res.ok || !id) throw new SesError("Couldn't look up the AWS account id", res.status, null);
    return id;
  };
  const ignoreExisting = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (error) {
      if (!(error instanceof SesError && error.code === "AlreadyExistsException")) throw error;
    }
  };
  return {
    async resourceArn(kind, name) {
      accountId ??= lookupAccount().catch((error) => {
        accountId = null;
        throw error;
      });
      return `arn:aws:ses:${cfg.region}:${await accountId}:${kind}/${name}`;
    },
    async ensureTenant(name, resourceArns, tags = {}) {
      await ignoreExisting(call("POST", "/tenants", { TenantName: name, Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value: Value.replace(TAG_VALUE, "_").slice(0, 256) || "_" })) }));
      for (const arn of resourceArns) await ignoreExisting(call("POST", "/tenants/resources", { TenantName: name, ResourceArn: arn }));
    },
    async createDomain(domain) {
      try {
        const r = await call<IdentityResponse>("POST", "/identities", { EmailIdentity: domain });
        return { dkimTokens: r?.DkimAttributes?.Tokens ?? [] };
      } catch (error) {
        // Already in our SES account (e.g. added again after removing it here): reuse it.
        if (error instanceof SesError && error.code === "AlreadyExistsException") {
          const r = await call<IdentityResponse>("GET", `/identities/${enc(domain)}`);
          return { dkimTokens: r?.DkimAttributes?.Tokens ?? [] };
        }
        throw error;
      }
    },
    async setMailFrom(domain, mailFromDomain) {
      await call("PUT", `/identities/${enc(domain)}/mail-from`, { MailFromDomain: mailFromDomain, BehaviorOnMxFailure: "USE_DEFAULT_VALUE" });
    },
    async getDomain(domain) {
      try {
        const r = await call<IdentityResponse>("GET", `/identities/${enc(domain)}`);
        return {
          verified: !!r?.VerifiedForSendingStatus,
          dkimStatus: r?.DkimAttributes?.Status ?? "NOT_STARTED",
          dkimTokens: r?.DkimAttributes?.Tokens ?? [],
          mailFromDomain: r?.MailFromAttributes?.MailFromDomain ?? null,
          mailFromStatus: r?.MailFromAttributes?.MailFromDomainStatus ?? null,
        };
      } catch (error) {
        if (error instanceof SesError && error.code === "NotFoundException") return null;
        throw error;
      }
    },
    async deleteDomain(domain) {
      try {
        await call("DELETE", `/identities/${enc(domain)}`);
      } catch (error) {
        if (!(error instanceof SesError && error.code === "NotFoundException")) throw error;
      }
    },
    async send(m) {
      const destination = { ToAddresses: [m.to], ...(m.cc?.length ? { CcAddresses: m.cc } : {}), ...(m.bcc?.length ? { BccAddresses: m.bcc } : {}) };
      const headers = Object.entries(m.headers ?? {}).map(([Name, Value]) => ({ Name, Value }));
      const tags = Object.entries(m.tags ?? {}).map(([Name, Value]) => ({ Name, Value: Value.replace(TAG_VALUE, "_").slice(0, 256) || "_" }));
      if (m.attachments?.length) {
        // Files need a full MIME message (Raw content).
        const { buildRawEmail } = await import("./messaging-providers");
        const raw = await buildRawEmail({ from: m.from, to: m.to, cc: m.cc, replyTo: m.replyTo ?? undefined, subject: m.subject, text: m.text, headers: m.headers, attachments: m.attachments, ...(m.html ? { html: m.html } : {}) } as Parameters<typeof buildRawEmail>[0]);
        const r = await call<{ MessageId: string }>("POST", "/outbound-emails", {
          FromEmailAddress: m.from,
          Destination: destination,
          Content: { Raw: { Data: raw.toString("base64") } },
          EmailTags: tags,
          ConfigurationSetName: m.configurationSet ?? undefined,
          TenantName: m.tenant ?? undefined,
        });
        if (!r?.MessageId) throw new SesError("SES didn't return a message id", 502, null);
        return { messageId: r.MessageId };
      }
      const r = await call<{ MessageId: string }>("POST", "/outbound-emails", {
        FromEmailAddress: m.from,
        Destination: destination,
        ReplyToAddresses: m.replyTo ? [m.replyTo] : undefined,
        Content: {
          Simple: {
            Subject: { Data: m.subject, Charset: "UTF-8" },
            Body: { Text: { Data: m.text, Charset: "UTF-8" }, ...(m.html ? { Html: { Data: m.html, Charset: "UTF-8" } } : {}) },
            ...(headers.length ? { Headers: headers } : {}),
          },
        },
        EmailTags: tags,
        ConfigurationSetName: m.configurationSet ?? undefined,
        TenantName: m.tenant ?? undefined,
      });
      if (!r?.MessageId) throw new SesError("SES didn't return a message id", 502, null);
      return { messageId: r.MessageId };
    },
  };
}

// ── DNS records to show the client ──────────────────────────────────────────────────────

/** One DNS record to add. `priority` is set on MX records only; DNS providers take it in a field of its own. */
export type SesDnsRecord = { purpose: string; type: "CNAME" | "MX" | "TXT"; name: string; priority?: number; value: string; required: boolean };

export const mailFromFor = (domain: string) => `bounce.${domain}`;

/** DKIM (required), MAIL FROM MX + SPF (alignment; recommended) and DMARC (recommended). */
export function domainDnsRecords(domain: string, dkimTokens: string[], region: string, mailFromDomain: string | null = mailFromFor(domain)): SesDnsRecord[] {
  const records: SesDnsRecord[] = dkimTokens.map((t) => ({ purpose: "DKIM", type: "CNAME", name: `${t}._domainkey.${domain}`, value: `${t}.dkim.amazonses.com`, required: true }));
  if (mailFromDomain) {
    records.push({ purpose: "MAIL FROM", type: "MX", name: mailFromDomain, priority: 10, value: `feedback-smtp.${region}.amazonses.com`, required: false });
    records.push({ purpose: "SPF", type: "TXT", name: mailFromDomain, value: "v=spf1 include:amazonses.com ~all", required: false });
  }
  records.push({ purpose: "DMARC", type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;", required: false });
  return records;
}

/** The subdomain replies come back to when a sending domain has its own reply address (SES receiving). */
export const replySubdomain = (domain: string) => `reply.${domain}`;

/**
 * DNS for replies at reply.<domain>: the MX record that hands its mail to SES receiving, and the DKIM CNAMEs
 * that verify the reply subdomain as an identity in the receiving region. All required.
 */
export function replyDnsRecords(domain: string, dkimTokens: string[], receivingRegion: string): SesDnsRecord[] {
  const reply = replySubdomain(domain);
  return [
    { purpose: "Replies (MX)", type: "MX", name: reply, priority: 10, value: `inbound-smtp.${receivingRegion}.amazonaws.com`, required: true },
    ...dkimTokens.map((t): SesDnsRecord => ({ purpose: "Replies (DKIM)", type: "CNAME", name: `${t}._domainkey.${reply}`, value: `${t}.dkim.amazonses.com`, required: true })),
  ];
}

/** Plain-text body as simple HTML (needed for SES open and click tracking). Links become clickable. */
export function textToHtml(text: string) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const linked = esc(text).replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g, (u) => `<a href="${u}">${u}</a>`);
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#111">${linked.replace(/\r?\n/g, "<br>")}</body></html>`;
}
