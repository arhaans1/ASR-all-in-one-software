/**
 * "Inbound webhook" automations trigger: another app (Zapier, Make, Pabbly, a website, a CRM) posts JSON or a form
 * to the workflow's own URL, /api/hooks/workflows/<key>. The contact is found or created from the usual field names
 * (email, phone, name…), fields named like one of the account's contact fields fill it, and every field is kept on
 * the run for {{webhook.<field>}} in its steps. See docs/AUTOMATIONS-MCP.md "Inbound webhook".
 */
import { workflows, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { CONTACT_KEYS } from "./pages";
import { storedPhone } from "./phone";

export const INBOUND_MAX_FIELDS = 60;
const MAX_VALUE = 2000;

/** The secret part of a webhook URL: 24 URL-safe characters (144 random bits). */
export const newInboundKey = () => randomBytes(18).toString("base64url");
export const isInboundKey = (key: string) => /^[A-Za-z0-9_-]{20,64}$/.test(key);

/** "Contact Email" → "contact_email": the name {{webhook.*}} and custom fields use. */
export const webhookFieldKey = (key: string) =>
  key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.trim().slice(0, MAX_VALUE);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number" || typeof x === "boolean")) return v.join(", ").slice(0, MAX_VALUE);
  return null;
}

/**
 * Flattens the request into "field → text" (nested objects one level deep: {"contact": {"email": …}} gives
 * "contact_email", and the contact's details are read from inside it too), then picks out the contact.
 */
export function parseInboundWebhook(body: unknown): { contact: Record<string, string>; custom: Record<string, string>; fields: Record<string, string> } {
  const fields: Record<string, string> = {};
  const contact: Record<string, string> = {};
  const add = (rawKey: string, value: unknown, contactish: boolean) => {
    if (Object.keys(fields).length >= INBOUND_MAX_FIELDS) return;
    const key = webhookFieldKey(rawKey);
    const v = text(value);
    if (!key || v === null || v === "" || key in fields) return;
    fields[key] = v;
    const as = CONTACT_KEYS[contactish ? key.replace(/^(contact|customer|lead|user|person)_/, "") : key];
    if (as === "name") {
      const [first, ...rest] = v.split(/\s+/);
      contact.first_name ??= first!.slice(0, 100);
      if (rest.length) contact.last_name ??= rest.join(" ").slice(0, 100);
    } else if (as && !contact[as]) contact[as] = v.slice(0, as === "email" ? 254 : 100);
  };
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const [k, v] of Object.entries(body as Record<string, unknown>).slice(0, 200)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const nested = /^(contact|customer|lead|user|person|data|fields)$/i.test(k);
        for (const [k2, v2] of Object.entries(v as Record<string, unknown>).slice(0, 100)) add(nested && /^(data|fields)$/i.test(k) ? k2 : `${k}_${k2}`, v2, nested);
      } else add(k, v, false);
    }
  }
  if (contact.email) {
    contact.email = contact.email.toLowerCase();
    if (!z.email().safeParse(contact.email).success) delete contact.email;
  }
  if (contact.phone) contact.phone = storedPhone(contact.phone);
  return { contact, custom: { ...fields }, fields };
}

export type InboundResult = { ok: true; enrolled: boolean; reason?: "off" };

/** For the webhook route (withService): saves the contact and starts the workflow. */
export async function receiveInboundWebhook(tx: UserTx, key: string, body: unknown): Promise<InboundResult> {
  if (!isInboundKey(key)) throw new UserFacingError("Unknown webhook.", "not_found");
  const { contact, custom, fields } = parseInboundWebhook(body);
  try {
    const [row] = await tx.execute<{ r: { enrolled: boolean; reason?: "off" } }>(
      sql`select app.workflow_inbound(${key}, ${JSON.stringify(contact)}::jsonb, ${JSON.stringify(custom)}::jsonb, ${JSON.stringify(fields)}::jsonb) as r`,
    );
    return { ok: true, enrolled: row?.r.enrolled === true, ...(row?.r.reason ? { reason: row.r.reason } : {}) };
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
    if (code === "P0002") throw new UserFacingError("Unknown webhook.", "not_found");
    if (code === "22023") throw new UserFacingError("Send an email or phone field (e.g. \"email\": \"…\") so the contact can be found or created.", "no_contact");
    if (code === "22001") throw new UserFacingError("The request is too large.", "too_large");
    throw error;
  }
}

export type InboundInfo = { key: string | null; sample: Record<string, string> | null; receivedAt: string | null };

/** The builder's view: the workflow's key (null until a webhook trigger is saved) and the last request's fields. */
export async function workflowInboundInfo(tx: UserTx, subAccountId: string, workflowId: string): Promise<InboundInfo | null> {
  const [row] = await tx
    .select({ key: workflows.inboundKey, sample: workflows.inboundSample, at: workflows.inboundAt })
    .from(workflows)
    .where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId)));
  if (!row) return null;
  return { key: row.key, sample: row.sample ?? null, receivedAt: row.at ? new Date(row.at).toISOString() : null };
}

/** A new URL for the webhook (the old one stops working at once). */
export async function regenerateInboundKey(tx: UserTx, subAccountId: string, workflowId: string): Promise<string> {
  const key = newInboundKey();
  try {
    const rows = await tx
      .update(workflows)
      .set({ inboundKey: key })
      .where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId)))
      .returning({ id: workflows.id });
    if (!rows.length) throw new UserFacingError("Only people who can edit automations can change the webhook URL.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can edit automations can change the webhook URL.");
    throw error;
  }
  return key;
}
