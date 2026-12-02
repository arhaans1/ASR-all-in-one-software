import { spendCsv } from "@asr/core";
import { asUser, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The month's AI usage as CSV. Row-level security decides which rows each person gets. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const agencyId = url.searchParams.get("agency") ?? "";
  const sub = url.searchParams.get("sub") || undefined;
  const month = url.searchParams.get("month") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(agencyId) || (sub && !/^[0-9a-f-]{36}$/i.test(sub)) || !/^\d{4}-\d{2}$/.test(month)) return new Response("agency, month (YYYY-MM) and optional sub are required", { status: 400 });
  await requireUser();
  const csv = await asUser((tx) => spendCsv(tx, { agencyId, subAccountId: sub }, month));
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="ai-spend-${month}${sub ? "-account" : ""}.csv"`, "cache-control": "no-store" } });
}
