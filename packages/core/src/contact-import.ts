import { contacts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { contactInput, textArray } from "./contacts";
import { listCustomFields, parseCustomValues, type StoredCustomValue } from "./custom-fields";
import { assertWithinLimit } from "./plans";

/** One spreadsheet row after column mapping. `line` is the row number shown to the user. */
export type ImportRow = {
  line: number;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  companyName?: string;
  source?: string;
  tags?: string;
  custom?: Record<string, string>;
};

export type ImportOptions = {
  /** What to do when a row's email matches an existing contact (or an earlier row). */
  onDuplicate: "skip" | "update";
  /** Tags added to every imported contact, e.g. "imported-nov-2026". */
  addTags?: string[];
};

export type ImportResult = {
  created: number;
  updated: number;
  skipped: number;
  errors: { line: number; message: string }[];
};

export const IMPORT_BATCH_MAX = 500;

const splitTags = (raw?: string) =>
  (raw ?? "")
    .split(/[,;|]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((t) => t.slice(0, 50));

/** "Priya Sharma" → first "Priya", last "Sharma"; only used when no first/last columns are mapped. */
function splitName(full?: string): { firstName?: string; lastName?: string } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || undefined };
}

/**
 * Imports one batch of mapped rows. Each row is validated on its own: bad rows are reported
 * (with their line number) and the rest still import. Updates only fill in values present in
 * the file; they never blank out existing data, and tags are added rather than replaced.
 */
export async function importContacts(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  rows: ImportRow[],
  options: ImportOptions,
): Promise<ImportResult> {
  if (rows.length > IMPORT_BATCH_MAX) throw new Error(`Import at most ${IMPORT_BATCH_MAX} rows per batch`);
  const onDuplicate = z.enum(["skip", "update"]).parse(options.onDuplicate);
  const extraTags = splitTags((options.addTags ?? []).join(","));
  const defs = await listCustomFields(tx, scope.subAccountId);
  const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };

  type Prepared = {
    line: number;
    data: ReturnType<typeof contactInput.parse>;
    custom: Record<string, StoredCustomValue>;
  };
  const prepared: Prepared[] = [];
  for (const row of rows) {
    const names = row.firstName || row.lastName ? { firstName: row.firstName, lastName: row.lastName } : splitName(row.fullName);
    const parsed = contactInput.safeParse({
      ...names,
      email: row.email ?? "",
      phone: row.phone ?? "",
      companyName: row.companyName ?? "",
      source: row.source ?? "",
      tags: [...new Set([...splitTags(row.tags), ...extraTags])],
    });
    if (!parsed.success) {
      const isEmpty = !Object.values({ ...names, e: row.email, p: row.phone, c: row.companyName }).some((v) => v && String(v).trim());
      if (isEmpty) result.skipped++; // blank line in the spreadsheet
      else result.errors.push({ line: row.line, message: parsed.error.issues[0]?.message ?? "Invalid row" });
      continue;
    }
    const custom = parseCustomValues(defs, row.custom ?? {});
    if (custom.errors.length) {
      result.errors.push({ line: row.line, message: custom.errors.join("; ") });
      continue;
    }
    prepared.push({ line: row.line, data: parsed.data, custom: custom.set });
  }

  // Existing contacts with the same emails.
  const emails = [...new Set(prepared.map((p) => p.data.email).filter((e): e is string => !!e))];
  const existing = new Map<string, string>();
  if (emails.length) {
    const found = await tx
      .select({ id: contacts.id, email: sql<string>`lower(${contacts.email})` })
      .from(contacts)
      .where(and(eq(contacts.subAccountId, scope.subAccountId), sql`lower(${contacts.email}) = any(${textArray(emails)})`));
    for (const f of found) existing.set(f.email, f.id);
  }

  // Plan limit: count only the rows that would create new contacts.
  const newRows = prepared.filter((p) => !p.data.email || !existing.has(p.data.email)).length;
  if (newRows > 0) await assertWithinLimit(tx, scope.agencyId, "contacts", newRows);

  for (const p of prepared) {
    const email = p.data.email ?? null;
    // Matches an existing contact, or one created from an earlier row of this same import.
    const targetId = email ? existing.get(email) : undefined;

    if (targetId) {
      if (onDuplicate === "skip") {
        result.skipped++;
        continue;
      }
      const d = p.data;
      await tx
        .update(contacts)
        .set({
          firstName: d.firstName ?? sql`${contacts.firstName}`,
          lastName: d.lastName ?? sql`${contacts.lastName}`,
          phone: d.phone ?? sql`${contacts.phone}`,
          companyName: d.companyName ?? sql`${contacts.companyName}`,
          source: d.source ?? sql`${contacts.source}`,
          tags: sql`(select coalesce(array_agg(distinct t order by t), '{}') from unnest(${contacts.tags} || ${textArray(d.tags)}) as t)`,
          customFields: sql`${contacts.customFields} || ${JSON.stringify(p.custom)}::jsonb`,
        })
        .where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, targetId)));
      result.updated++;
      continue;
    }

    const [row] = await tx
      .insert(contacts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        ownerUserId: scope.userId,
        ...p.data,
        customFields: p.custom,
      })
      .returning({ id: contacts.id });
    if (email) existing.set(email, row!.id);
    result.created++;
  }
  return result;
}
