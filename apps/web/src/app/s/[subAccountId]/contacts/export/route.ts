import { decodeFilter, exportContacts, formatCustomValue, listCustomFields, toCsv } from "@asr/core";
import type { NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";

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

  // Days in the account's time zone (the server runs in UTC).
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.subAccount.timezone || "Asia/Kolkata" });
  const header = ["First name", "Last name", "Email", "Phone", "Company", "Tags", "Source", ...fields.map((f) => f.label), "Added"];
  const body = rows.map((c) => [
    c.firstName,
    c.lastName,
    c.email,
    c.phone,
    c.companyName,
    c.tags.join(", "),
    c.source,
    ...fields.map((f) => formatCustomValue(f, c.customFields[f.key])),
    day.format(c.createdAt),
  ]);

  const slug = ctx.subAccount.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "contacts";
  const date = day.format(new Date());
  // Byte-order mark so Excel reads Indian names and ₹ correctly.
  return new Response(`\uFEFF${toCsv([header, ...body])}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-contacts-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
