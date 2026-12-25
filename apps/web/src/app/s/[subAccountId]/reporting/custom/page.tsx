import { describeReport, listCustomReports } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { buttonClass } from "@/components/ui/button";
import { Card, EmptyState, PageHeader, formatDate, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Custom reports" };

/** The account's saved custom reports (docs/REPORTING.md "Custom reports"). */
export default async function CustomReportsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "reporting");
  const reports = await asUser((tx) => listCustomReports(tx, subAccountId));
  const base = `/s/${subAccountId}/reporting/custom`;
  return (
    <>
      <PageHeader
        title="Custom reports"
        description="Build your own report: pick what to count, how to group it and the chart. Saved reports are shared with your team."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<Link href={`${base}/new`} className={buttonClass()}>New report</Link>}
      />
      {reports.length === 0 ? (
        <EmptyState title="No custom reports yet">For example: deal value by stage, appointments by status, or payments by product.</EmptyState>
      ) : (
        <Card className="overflow-x-auto" data-custom-reports="">
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Report</th>
                <th className={table.th}>Shows</th>
                <th className={table.th}>Last changed</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr data-click-row="" key={r.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/${r.id}`} className="font-medium text-ink hover:underline">{r.name}</RowLink>
                  </td>
                  <td className={`${table.td} text-muted`}>{describeReport(r.definition)}</td>
                  <td className={`${table.td} text-muted`}>{formatDate(r.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
