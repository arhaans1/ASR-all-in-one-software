import { exportObjectRecords, toCsv } from "@asr/core";
import { objectRecordsCsvTable } from "@/lib/csv-tables";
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
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  // Days in the account's time zone (the server runs in UTC).
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  const slug = data.object.pluralName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "records";
  // Byte-order mark so Excel reads Indian names and ₹ correctly.
  return new Response(`﻿${toCsv(objectRecordsCsvTable(data, tz))}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-${day.format(new Date())}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

