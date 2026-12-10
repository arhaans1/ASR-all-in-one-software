import { socialAccounts, socialLeads, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { socialMetaApp } from "./social";
import { graphClient } from "./social-publish";

/**
 * Facebook Lead Ads (docs/SOCIAL.md "Lead forms"), like GoHighLevel's "Facebook lead form submitted". Each connected
 * Page is subscribed to Meta's `leadgen` webhook field; a delivery names the lead, the server reads its answers with the
 * Page token (app_service, never logged) and app.social_record_lead adds or updates the contact, keeps the answers and
 * starts the "Facebook lead form submitted" automations.
 *
 * Off until SOCIAL_META_LEADS=1: the Meta app needs the leads_retrieval and pages_manage_ads permissions approved first,
 * and Pages connected before then reconnect once to grant them.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;
export type LeadDeps = { fetch?: Fetch; appSecret?: string | null; decrypt?: (s: string) => string; base?: string };

export const socialLeadsEnabled = (env: Record<string, string | undefined> = process.env) => env.SOCIAL_META_LEADS === "1";

export type LeadgenEvent = { pageId: string; leadgenId: string; formId: string | null; adId: string | null; createdTime: string | null };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 200) : []);
const id = (v: unknown) => {
  const s = typeof v === "string" ? v : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : null;
  return s && /^\d{1,30}$/.test(s) ? s : null;
};

/** The leads in one "page" webhook delivery (changes with field "leadgen"); anything else is left out. */
export function parseLeadgenWebhook(body: unknown): LeadgenEvent[] {
  const b = obj(body);
  if (b?.object !== "page") return [];
  const out: LeadgenEvent[] = [];
  for (const e of arr(b.entry)) {
    const entry = obj(e);
    for (const ch of arr(entry?.changes)) {
      const change = obj(ch);
      const v = obj(change?.value);
      if (change?.field !== "leadgen" || !v) continue;
      const pageId = id(v.page_id) ?? id(entry?.id);
      const leadgenId = id(v.leadgen_id);
      if (!pageId || !leadgenId) continue;
      const t = typeof v.created_time === "number" ? new Date(v.created_time * 1000).toISOString() : null;
      out.push({ pageId, leadgenId, formId: id(v.form_id), adId: id(v.ad_id), createdTime: t });
    }
  }
  return out;
}

export type LeadField = { name: string; values: string[] };

/**
 * Meta's answers to the contact: email, phone, first / last name (or the full name split at the first space). Every
 * other answer is offered as a custom field by its question key (lower case, a-z 0-9 _), so a contact field with the
 * same key (e.g. "city", or a custom question "budget") gets filled.
 */
export function leadToContact(fields: LeadField[]) {
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const f = fields.find((x) => x.name.toLowerCase() === k);
      const v = f?.values.find((x) => x.trim());
      if (v) return v.trim();
    }
    return null;
  };
  const full = get("full_name", "name");
  const [firstFromFull, ...rest] = (full ?? "").split(/\s+/).filter(Boolean);
  const contact = {
    email: get("email", "work_email")?.toLowerCase().slice(0, 320) ?? null,
    phone: get("phone_number", "phone", "work_phone_number")?.slice(0, 40) ?? null,
    first_name: (get("first_name") ?? firstFromFull ?? null)?.slice(0, 100) ?? null,
    last_name: (get("last_name") ?? (rest.length ? rest.join(" ") : null))?.slice(0, 100) ?? null,
  };
  const used = new Set(["email", "work_email", "phone_number", "phone", "work_phone_number", "full_name", "name", "first_name", "last_name"]);
  const custom: Record<string, string> = {};
  for (const f of fields) {
    const key = f.name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
    if (!key || used.has(f.name.toLowerCase()) || key in custom) continue;
    const v = f.values.filter((x) => x.trim()).join(", ").slice(0, 2000);
    if (v) custom[key] = v;
  }
  return { contact, custom };
}

type RouteRow = { account_id: string; page_id: string; encrypted_token: string };
type GraphLead = { id?: string; created_time?: string; form_id?: string; ad_id?: string; ad_name?: string; campaign_name?: string; field_data?: { name?: unknown; values?: unknown }[] };

const safeError = (e: unknown) => (e instanceof Error ? e.message : "error").replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 300);

/**
 * Reads one lead from Meta and records it for every client account that connected the Page. Returns how many accounts
 * recorded it (repeat deliveries count 0). Errors for one account don't stop the others.
 */
export async function recordLeadEvent(run: Run, ev: LeadgenEvent, deps: LeadDeps = {}): Promise<number> {
  const routes = await run((tx) => tx.execute<RouteRow>(sql`select account_id, page_id, encrypted_token from app.social_route('facebook', ${ev.pageId})`));
  const appSecret = deps.appSecret === undefined ? socialMetaApp()?.appSecret ?? null : deps.appSecret;
  let recorded = 0;
  for (const route of routes) {
    try {
      const g = graphClient((deps.decrypt ?? decryptSecret)(route.encrypted_token), { fetch: deps.fetch, appSecret, base: deps.base });
      const lead = await g.get<GraphLead>(ev.leadgenId, { fields: "created_time,field_data,form_id,ad_id,ad_name,campaign_name" });
      const formId = id(lead.form_id) ?? ev.formId;
      if (!formId) continue;
      const form = await g.get<{ name?: string }>(formId, { fields: "name" }).catch(() => ({ name: undefined }));
      const fields: LeadField[] = (lead.field_data ?? []).slice(0, 100).flatMap((f) => {
        const name = typeof f.name === "string" ? f.name.slice(0, 100) : null;
        const values = Array.isArray(f.values) ? f.values.filter((v): v is string => typeof v === "string").map((v) => v.slice(0, 2000)).slice(0, 20) : [];
        return name ? [{ name, values }] : [];
      });
      const { contact, custom } = leadToContact(fields);
      const payload = {
        leadgen_id: ev.leadgenId, form_id: formId, form_name: typeof form.name === "string" ? form.name : null,
        ad_id: id(lead.ad_id) ?? ev.adId, ad_name: lead.ad_name ?? null, campaign_name: lead.campaign_name ?? null,
        created_time: lead.created_time && !Number.isNaN(Date.parse(lead.created_time)) ? new Date(lead.created_time).toISOString() : ev.createdTime,
        contact, custom, fields,
      };
      const [row] = await run((tx) => tx.execute<{ r: { lead_id?: string; reason?: string } | null }>(sql`select app.social_record_lead(${route.account_id}::uuid, ${JSON.stringify(payload)}::jsonb) as r`));
      if (row?.r?.lead_id) recorded += 1;
      else if (row?.r?.reason) console.warn("social leads: lead not recorded:", row.r.reason);
    } catch (error) {
      console.error("social leads: couldn't record a lead", safeError(error));
    }
  }
  return recorded;
}

export type LeadFormChoice = { id: string; name: string; accountId: string };

/** Forms that sent leads to the account (newest first): choices for the trigger and the leads list's filter. */
export async function listLeadForms(tx: UserTx, subAccountId: string): Promise<LeadFormChoice[]> {
  const rows = await tx
    .select({ id: socialLeads.formId, name: sql<string | null>`(array_agg(${socialLeads.formName} order by ${socialLeads.submittedAt} desc))[1]`, accountId: sql<string>`(array_agg(${socialLeads.accountId}::text order by ${socialLeads.submittedAt} desc))[1]` })
    .from(socialLeads)
    .where(eq(socialLeads.subAccountId, subAccountId))
    .groupBy(socialLeads.formId)
    .orderBy(sql`max(${socialLeads.submittedAt}) desc`)
    .limit(200);
  return rows.map((r) => ({ id: r.id, name: r.name ?? `Form ${r.id}`, accountId: r.accountId }));
}

export type LeadRow = { id: string; contactId: string; formId: string; formName: string | null; adName: string | null; campaignName: string | null; page: string; fields: LeadField[]; submittedAt: Date };

/** The latest leads (all, one form, or one contact's), newest first. */
export async function listSocialLeads(tx: UserTx, subAccountId: string, opts: { formId?: string | null; contactId?: string | null; limit?: number } = {}): Promise<LeadRow[]> {
  return tx
    .select({
      id: socialLeads.id, contactId: socialLeads.contactId, formId: socialLeads.formId, formName: socialLeads.formName, adName: socialLeads.adName,
      campaignName: socialLeads.campaignName, page: socialAccounts.name, fields: socialLeads.fields, submittedAt: socialLeads.submittedAt,
    })
    .from(socialLeads)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialLeads.accountId))
    .where(and(
      eq(socialLeads.subAccountId, subAccountId),
      opts.formId ? eq(socialLeads.formId, opts.formId) : undefined,
      opts.contactId ? eq(socialLeads.contactId, opts.contactId) : undefined,
    ))
    .orderBy(desc(socialLeads.submittedAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}
