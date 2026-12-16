import { canSeeAgencySection, emailUsageByAccount, emailUsageCsv, parseUsageMonth } from "@asr/core";
import { asUser, requireAgency } from "@/lib/session";

export const dynamic = "force-dynamic";

/** One month's built-in email per client account as CSV (?month=YYYY-MM). Row-level security decides the rows. */
export async function GET(request: Request, { params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const access = await requireAgency(agencyId);
  if (!canSeeAgencySection(access, "usage")) return new Response("You don't have access to this part of the agency.", { status: 403 });
  const monthStart = parseUsageMonth(new URL(request.url).searchParams.get("month"));
  const rows = await asUser((tx) => emailUsageByAccount(tx, { agencyId }, monthStart));
  const month = monthStart.toISOString().slice(0, 7);
  return new Response(emailUsageCsv(rows, monthStart), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="email-usage-${month}.csv"`, "cache-control": "no-store" },
  });
}
