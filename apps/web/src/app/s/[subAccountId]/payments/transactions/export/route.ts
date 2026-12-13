import { parseTransactionFilter, transactionsCsv, transactionsCsvRows } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The filtered transactions as CSV (the account's time zone), read with the viewer's own permissions. */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const filter = parseTransactionFilter(Object.fromEntries(new URL(req.url).searchParams));
  const rows = await asUser((tx) => transactionsCsvRows(tx, subAccountId, filter, tz));
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Response(`﻿${transactionsCsv(rows)}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="transactions-${day}.csv"`, "cache-control": "no-store" },
  });
}
