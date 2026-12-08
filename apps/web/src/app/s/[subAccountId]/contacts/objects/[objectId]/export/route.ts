import { exportObjectRecords, objectFieldDefs, toCsv } from "@asr/core";
import type { NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";

/**
 * "Export CSV" on a custom object's page (docs/CONTACTS.md "Custom objects"): its records as a CSV file with the same
 * columns "Import CSV" reads (name, fields, Contact email, Contact phone), plus every linked contact and the date added.
 * Read as the person (RLS).
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ subAccountId: string; objectId: string }> }) {
  const { subAccountId, objectId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  if (!/^[0-9a-f-]{36}$/i.test(objectId)) return new Response("Not found", { status: 404 });
  const data = await asUser((tx) => exportObjectRecords(tx, subAccountId, objectId)).catch(() => null);
  if (!data) return new Response("Not found", { status: 404 });
  const { object, rows } = data;
  const defs = objectFieldDefs(object.fields);
  // Days in the account's time zone (the server runs in UTC).
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.subAccount.timezone || "Asia/Kolkata" });
  const header = [object.primaryLabel, ...defs.map((d) => d.label), "Contact email", "Contact phone", "Contacts", "Added"];
  const body = rows.map((r) => [r.name, ...defs.map((d) => cell(r.values[d.key])), r.email, r.phone, r.people.filter(Boolean).join(", "), day.format(r.createdAt)]);
  const slug = object.pluralName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "records";
  // Byte-order mark so Excel reads Indian names and ₹ correctly.
  return new Response(`﻿${toCsv([header, ...body])}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-${day.format(new Date())}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

/** Values as "Import CSV" reads them: plain numbers, dates as YYYY-MM-DD, Yes / No, choices joined with commas. */
function cell(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map(String).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}
