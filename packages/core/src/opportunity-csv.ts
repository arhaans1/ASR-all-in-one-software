import { contacts, opportunities, pipelineStages, pipelines, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { DateRangeValue } from "./date-range";
import { dateFilterWhere } from "./report-window";
import { contactInput, textArray } from "./contacts";
import { formatCustomValue, listCustomFields, parseCustomValues, type CustomFieldDef } from "./custom-fields";
import { UserFacingError } from "./errors";
import type { DealStatus } from "./opportunities";
import { normalizeStoredPhone } from "./phone";
import { assertWithinLimit } from "./plans";

// ── Export ──────────────────────────────────────────────────────────────────────────

export type DealExportRow = {
  title: string;
  pipeline: string;
  stage: string;
  status: DealStatus;
  value: number;
  currency: string;
  lostReason: string | null;
  contactName: string;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  owner: string | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
};

export const DEAL_EXPORT_MAX = 50_000;

/** True when the person may download deals (they carry the contact's email and phone): the "Export contacts" permission. */
export async function canExportDeals(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean | null }>(sql`select app.can(${subAccountId}::uuid, 'contacts.export') as ok`);
  return row?.ok === true;
}

/**
 * Deals of the account as the person sees them (RLS), optionally of one pipeline and one status, in pipeline and stage
 * order, newest first within a stage. Contact columns are empty when the person can't open Contacts.
 */
export async function exportOpportunities(
  tx: UserTx,
  subAccountId: string,
  filter: { pipelineId?: string | null; status?: DealStatus | null; /** When the deal was added. */ added?: DateRangeValue } = {},
): Promise<DealExportRow[]> {
  const where = [eq(opportunities.subAccountId, subAccountId)];
  if (filter.pipelineId) where.push(eq(opportunities.pipelineId, filter.pipelineId));
  if (filter.status) where.push(eq(opportunities.status, filter.status));
  where.push(...dateFilterWhere(subAccountId, opportunities.createdAt, filter.added));
  const rows = await tx
    .select({
      title: opportunities.title,
      pipeline: pipelines.name,
      stage: pipelineStages.name,
      status: opportunities.status,
      value: opportunities.value,
      currency: opportunities.currency,
      lostReason: opportunities.lostReason,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      companyName: contacts.companyName,
      owner: sql<string | null>`coalesce(nullif(${profiles.fullName}, ''), ${profiles.email})`,
      customFields: opportunities.customFields,
      createdAt: opportunities.createdAt,
      updatedAt: opportunities.updatedAt,
    })
    .from(opportunities)
    .innerJoin(pipelines, eq(pipelines.id, opportunities.pipelineId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, opportunities.stageId))
    .leftJoin(contacts, eq(contacts.id, opportunities.contactId))
    .leftJoin(profiles, eq(profiles.id, opportunities.ownerUserId))
    .where(and(...where))
    .orderBy(asc(pipelines.createdAt), asc(pipelineStages.position), asc(pipelineStages.createdAt), desc(opportunities.updatedAt))
    .limit(DEAL_EXPORT_MAX);
  return rows.map((r) => ({
    title: r.title,
    pipeline: r.pipeline,
    stage: r.stage,
    status: r.status,
    value: Number(r.value),
    currency: r.currency,
    lostReason: r.lostReason,
    contactName: [r.firstName, r.lastName].filter(Boolean).join(" "),
    email: r.email,
    phone: r.phone,
    companyName: r.companyName,
    owner: r.owner,
    customFields: r.customFields ?? {},
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

export const DEAL_CSV_COLUMNS = ["Deal name", "Pipeline", "Stage", "Status", "Value", "Currency", "Lost reason", "Contact name", "Email", "Phone", "Company", "Owner"];

/** Header and rows for the CSV (dates are days in the account's time zone). The same columns import back. */
export function dealTable(rows: DealExportRow[], fields: Pick<CustomFieldDef, "key" | "label" | "type">[], timeZone: string): (string | number | null)[][] {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "Asia/Kolkata" });
  const status: Record<DealStatus, string> = { open: "Open", won: "Won", lost: "Lost", abandoned: "Abandoned" };
  return [
    [...DEAL_CSV_COLUMNS, ...fields.map((f) => f.label), "Created", "Updated"],
    ...rows.map((r) => [
      r.title,
      r.pipeline,
      r.stage,
      status[r.status],
      r.value,
      r.currency,
      r.lostReason,
      r.contactName,
      r.email,
      r.phone,
      r.companyName,
      r.owner,
      ...fields.map((f) => formatCustomValue(f, r.customFields[f.key])),
      day.format(r.createdAt),
      day.format(r.updatedAt),
    ]),
  ];
}

// ── Import ──────────────────────────────────────────────────────────────────────────

/** True when a deal import may add the contacts it can't find: the "Import contacts" permission. */
export async function canImportContacts(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean | null }>(sql`select app.can(${subAccountId}::uuid, 'contacts.import') as ok`);
  return row?.ok === true;
}

/** One spreadsheet row after column mapping. `line` is the row number shown to the person. */
export type DealImportRow = {
  line: number;
  title?: string;
  stage?: string;
  status?: string;
  value?: string;
  currency?: string;
  lostReason?: string;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  companyName?: string;
  /** Deal custom fields by key. */
  custom?: Record<string, string>;
};

export const dealImportOptions = z.object({
  pipelineId: z.uuid("Pick a pipeline"),
  /** A deal with the same name for the same contact in this pipeline. */
  onDuplicate: z.enum(["skip", "update"]).default("skip"),
  /** Add a contact when no contact has the row's email or phone (needs "Import contacts"). */
  createContacts: z.boolean().default(true),
  /** Tags on contacts this import adds. */
  addTags: z.array(z.string().trim().min(1).max(50)).max(5).default([]),
});
export type DealImportOptions = z.input<typeof dealImportOptions>;

export type DealImportResult = {
  created: number;
  updated: number;
  skipped: number;
  contactsCreated: number;
  errors: { line: number; message: string }[];
};

export const DEAL_IMPORT_BATCH_MAX = 500;

const STATUS_WORDS: Record<string, DealStatus> = { open: "open", won: "won", win: "won", lost: "lost", lose: "lost", abandoned: "abandoned", abandon: "abandoned" };

/** "₹1,25,000.50" → 125000.5; "" → 0; null when it isn't a number. */
export function parseDealValue(raw: string | undefined): number | null {
  const v = (raw ?? "").replace(/[₹$€£,\s]|rs\.?|inr/gi, "");
  if (!v) return 0;
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const n = Number(v);
  return n <= 1e12 ? n : null;
}

const digits = (s: string) => s.replace(/\D/g, "");
const phoneKeys = (raw: string) => [...new Set([digits(normalizeStoredPhone(raw) ?? raw), digits(raw)].filter((d) => d.length >= 6))];

function splitName(full?: string): { firstName?: string; lastName?: string } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || undefined };
}

/**
 * Imports one batch of deals into a pipeline, as the person (RLS). Each row finds its contact by email, else by phone
 * (same digits), else adds the contact when allowed. The stage is matched by name (the first stage when empty), the
 * status defaults to open and the deal is named after the contact when the row has no name. A row whose contact
 * already has a deal of the same name in the pipeline is skipped or updated; updates only change values the file has.
 * Bad rows are reported with their line and the rest still import.
 */
export async function importOpportunities(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  rows: DealImportRow[],
  options: DealImportOptions,
): Promise<DealImportResult> {
  if (rows.length > DEAL_IMPORT_BATCH_MAX) throw new Error(`Import at most ${DEAL_IMPORT_BATCH_MAX} rows per batch`);
  const opts = dealImportOptions.parse(options);
  const result: DealImportResult = { created: 0, updated: 0, skipped: 0, contactsCreated: 0, errors: [] };

  const [pipeline] = await tx
    .select({ id: pipelines.id, name: pipelines.name, allowDuplicates: pipelines.allowDuplicateDeals })
    .from(pipelines)
    .where(and(eq(pipelines.subAccountId, scope.subAccountId), eq(pipelines.id, opts.pipelineId)));
  if (!pipeline) throw new UserFacingError("That pipeline doesn't exist here.");
  const stages = await tx
    .select({ id: pipelineStages.id, name: pipelineStages.name })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.subAccountId, scope.subAccountId), eq(pipelineStages.pipelineId, pipeline.id)))
    .orderBy(asc(pipelineStages.position), asc(pipelineStages.createdAt));
  if (stages.length === 0) throw new UserFacingError(`${pipeline.name} has no stages yet.`);
  const stageByName = new Map(stages.map((s) => [s.name.trim().toLowerCase(), s.id]));
  const defs = await listCustomFields(tx, scope.subAccountId, "opportunity");

  const canCreateContacts = opts.createContacts && (await canImportContacts(tx, scope.subAccountId));

  type Prepared = {
    line: number;
    title: string | null;
    stageId: string | null;
    status: DealStatus | null;
    value: number | null;
    currency: string | null;
    lostReason: string | null;
    custom: Record<string, unknown>;
    contact: NonNullable<ReturnType<typeof contactInput.safeParse>["data"]>;
    phoneKeys: string[];
  };
  const prepared: Prepared[] = [];
  for (const row of rows) {
    const names = row.firstName || row.lastName ? { firstName: row.firstName, lastName: row.lastName } : splitName(row.fullName);
    const isEmpty = ![row.title, row.email, row.phone, row.fullName, row.firstName, row.lastName, row.companyName].some((v) => v?.trim());
    if (isEmpty) {
      result.skipped++; // blank line in the spreadsheet
      continue;
    }
    const contact = contactInput.safeParse({
      ...names,
      email: row.email ?? "",
      phone: row.phone ?? "",
      companyName: row.companyName ?? "",
      tags: opts.addTags,
    });
    if (!contact.success) {
      result.errors.push({ line: row.line, message: contact.error.issues[0]?.message ?? "Add the contact's name, email or phone" });
      continue;
    }
    const stageName = row.stage?.trim();
    const stageId = stageName ? stageByName.get(stageName.toLowerCase()) : null;
    if (stageName && !stageId) {
      result.errors.push({ line: row.line, message: `${pipeline.name} has no stage called "${stageName}".` });
      continue;
    }
    const statusWord = row.status?.trim().toLowerCase();
    const status = statusWord ? (STATUS_WORDS[statusWord] ?? null) : null;
    if (statusWord && !status) {
      result.errors.push({ line: row.line, message: `Status "${row.status!.trim()}" isn't one of open, won, lost or abandoned.` });
      continue;
    }
    const value = row.value?.trim() ? parseDealValue(row.value) : null;
    if (row.value?.trim() && value === null) {
      result.errors.push({ line: row.line, message: `"${row.value.trim()}" isn't an amount.` });
      continue;
    }
    const currency = row.currency?.trim().toUpperCase() || null;
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      result.errors.push({ line: row.line, message: `Currency "${row.currency!.trim()}" should be a 3-letter code like INR.` });
      continue;
    }
    const custom = parseCustomValues(defs, row.custom ?? {});
    if (custom.errors.length) {
      result.errors.push({ line: row.line, message: custom.errors.join("; ") });
      continue;
    }
    prepared.push({
      line: row.line,
      title: row.title?.trim().slice(0, 200) || null,
      stageId: stageId ?? null,
      status,
      value,
      currency,
      lostReason: row.lostReason?.trim().slice(0, 500) || null,
      custom: custom.set,
      contact: contact.data,
      phoneKeys: contact.data.phone ? phoneKeys(contact.data.phone) : [],
    });
  }

  // Contacts with the rows' emails or phone digits.
  const emails = [...new Set(prepared.map((p) => p.contact.email).filter((e): e is string => !!e))];
  const phones = [...new Set(prepared.flatMap((p) => p.phoneKeys))];
  type Found = { id: string; name: string; email: string | null; digits: string | null };
  const found: Found[] =
    emails.length || phones.length
      ? await tx
          .select({
            id: contacts.id,
            name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, ${contacts.phone}, 'Contact')`,
            email: sql<string | null>`lower(${contacts.email})`,
            digits: sql<string | null>`regexp_replace(${contacts.phone}, '\\D', '', 'g')`,
          })
          .from(contacts)
          .where(
            and(
              eq(contacts.subAccountId, scope.subAccountId),
              sql`(lower(${contacts.email}) = any(${textArray(emails.length ? emails : [""])}) or regexp_replace(${contacts.phone}, '\\D', '', 'g') = any(${textArray(phones.length ? phones : [""])}))`,
            ),
          )
          .orderBy(asc(contacts.createdAt))
      : [];
  const byEmail = new Map<string, Found>();
  const byPhone = new Map<string, Found>();
  for (const f of found) {
    if (f.email && !byEmail.has(f.email)) byEmail.set(f.email, f);
    if (f.digits && !byPhone.has(f.digits)) byPhone.set(f.digits, f);
  }
  const match = (p: Prepared) => (p.contact.email && byEmail.get(p.contact.email)) || p.phoneKeys.map((k) => byPhone.get(k)).find(Boolean);

  // Plan limit: the contacts this batch would add (rows sharing an email or phone add one).
  if (canCreateContacts) {
    const keys = new Set<string>();
    let adding = 0;
    for (const p of prepared) {
      if (match(p)) continue;
      const k = p.contact.email ?? p.phoneKeys[0];
      if (k && keys.has(k)) continue;
      if (k) keys.add(k);
      adding++;
    }
    if (adding > 0) await assertWithinLimit(tx, scope.agencyId, "contacts", adding);
  }

  // Deals already in this pipeline for those contacts, by contact and lower-cased name; and each contact's newest open
  // deal, which an open row updates (or skips) whatever its name when the pipeline doesn't allow duplicate deals.
  const existingDeals = new Map<string, string>();
  const openDeal = new Map<string, string>();
  const dealKey = (contactId: string, title: string) => `${contactId}\u0000${title.toLowerCase()}`;
  if (found.length) {
    const deals = await tx
      .select({ id: opportunities.id, contactId: opportunities.contactId, title: opportunities.title, status: opportunities.status })
      .from(opportunities)
      .where(
        and(
          eq(opportunities.subAccountId, scope.subAccountId),
          eq(opportunities.pipelineId, pipeline.id),
          inArray(opportunities.contactId, found.map((f) => f.id)),
        ),
      )
      .orderBy(desc(opportunities.updatedAt));
    for (const d of deals) {
      if (!existingDeals.has(dealKey(d.contactId, d.title))) existingDeals.set(dealKey(d.contactId, d.title), d.id);
      if (d.status === "open" && !openDeal.has(d.contactId)) openDeal.set(d.contactId, d.id);
    }
  }

  for (const p of prepared) {
    let contact = match(p);
    if (!contact) {
      if (!canCreateContacts) {
        result.errors.push({
          line: p.line,
          message: opts.createContacts ? "No contact has this email or phone, and you can't add contacts." : "No contact has this email or phone.",
        });
        continue;
      }
      const [row] = await tx
        .insert(contacts)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ownerUserId: scope.userId, ...p.contact, source: p.contact.source ?? "Deal import" })
        .returning({ id: contacts.id, email: contacts.email, phone: contacts.phone, firstName: contacts.firstName, lastName: contacts.lastName });
      contact = {
        id: row!.id,
        name: [row!.firstName, row!.lastName].filter(Boolean).join(" ") || row!.email || row!.phone || "Contact",
        email: row!.email?.toLowerCase() ?? null,
        digits: row!.phone ? digits(row!.phone) : null,
      };
      if (contact.email) byEmail.set(contact.email, contact);
      for (const k of p.phoneKeys) byPhone.set(k, contact);
      result.contactsCreated++;
    }

    const title = p.title ?? contact.name;
    const existingId =
      existingDeals.get(dealKey(contact.id, title)) ??
      (!pipeline.allowDuplicates && (p.status ?? "open") === "open" ? openDeal.get(contact.id) : undefined);
    if (existingId) {
      if (opts.onDuplicate === "skip") {
        result.skipped++;
        continue;
      }
      await tx
        .update(opportunities)
        .set({
          ...(p.stageId ? { stageId: p.stageId } : {}),
          ...(p.status ? { status: p.status, lostReason: p.status === "lost" ? p.lostReason : null } : p.lostReason ? { lostReason: p.lostReason } : {}),
          ...(p.value !== null ? { value: p.value.toFixed(2) } : {}),
          ...(p.currency ? { currency: p.currency } : {}),
          ...(Object.keys(p.custom).length ? { customFields: sql`${opportunities.customFields} || ${JSON.stringify(p.custom)}::jsonb` } : {}),
        })
        .where(and(eq(opportunities.subAccountId, scope.subAccountId), eq(opportunities.id, existingId)));
      result.updated++;
      continue;
    }

    const status = p.status ?? "open";
    const [deal] = await tx
      .insert(opportunities)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        ownerUserId: scope.userId,
        pipelineId: pipeline.id,
        stageId: p.stageId ?? stages[0]!.id,
        contactId: contact.id,
        title,
        value: (p.value ?? 0).toFixed(2),
        currency: p.currency ?? "INR",
        status,
        lostReason: status === "lost" ? p.lostReason : null,
        customFields: p.custom,
      })
      .returning({ id: opportunities.id });
    existingDeals.set(dealKey(contact.id, title), deal!.id);
    if (status === "open" && !openDeal.has(contact.id)) openDeal.set(contact.id, deal!.id);
    result.created++;
  }
  return result;
}
