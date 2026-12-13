import { decodeFilter, exportContacts, exportContactsByIds, listCustomFields, toCsv } from "@asr/core";
import { contactsCsvTable } from "@/lib/csv-tables";
import type { NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";

type Ctx = Awaited<ReturnType<typeof requireModule>>;
type Rows = Awaited<ReturnType<typeof exportContacts>>;

/** Downloads the contacts matching the list's filters (?f=, ?q=, ?tag=) as a CSV file (opens in Excel / Google Sheets). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const sp = request.nextUrl.searchParams;
  const filter = decodeFilter(sp.get("f"));
  const q = sp.get("q") ?? filter.q;
  const tag = sp.get("tag") ?? undefined;

  const { rows, fields } = await asUser(async (tx) => ({
    rows: await exportContacts(tx, subAccountId, { ...filter, q, tag }),
    fields: await listCustomFields(tx, subAccountId),
  }));
  return csvResponse(ctx, rows, fields);
}

/**
 * "Export" in the contacts list's selection bar: the ticked contacts (form field `ids`, comma-separated, up to 5,000).
 * A form POST so thousands of ids fit; read as the person (RLS), like the filtered export.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const form = await request.formData();
  const ids = String(form.get("ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  try {
    const { rows, fields } = await asUser(async (tx) => ({
      rows: await exportContactsByIds(tx, subAccountId, ids),
      fields: await listCustomFields(tx, subAccountId),
    }));
    return csvResponse(ctx, rows, fields);
  } catch {
    return new Response("Pick between 1 and 5,000 contacts to export.", { status: 400 });
  }
}

function csvResponse(ctx: Ctx, rows: Rows, fields: Awaited<ReturnType<typeof listCustomFields>>) {
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  // Days in the account's time zone (the server runs in UTC).
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  const slug = ctx.subAccount.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "contacts";
  const date = day.format(new Date());
  // Byte-order mark so Excel reads Indian names and ₹ correctly.
  return new Response(`﻿${toCsv(contactsCsvTable(rows, fields, tz))}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-contacts-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
