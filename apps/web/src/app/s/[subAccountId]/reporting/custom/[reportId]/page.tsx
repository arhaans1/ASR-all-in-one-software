import { canManage, customReportParams, describeReport, getCustomReport, pinnedReportIds, runCustomReport } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { PrintReportButton } from "@/components/print-report-button";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, getShellData, requireModule } from "@/lib/session";
import { deleteCustomReportAction, pinCustomReportAction } from "../actions";
import { ReportView } from "../report-view";

export const metadata = { title: "Custom report" };

/** A saved custom report, counted now as the viewer (RLS), with CSV, Edit and Delete. */
export default async function CustomReportPage({ params }: { params: Promise<{ subAccountId: string; reportId: string }> }) {
  const { subAccountId, reportId } = await params;
  const [ctx, shell] = await Promise.all([requireModule(subAccountId, "reporting"), getShellData()]);
  const report = await asUser((tx) => getCustomReport(tx, subAccountId, reportId));
  if (!report) notFound();
  const result = await asUser((tx) => runCustomReport(tx, subAccountId, report.definition));
  const base = `/s/${subAccountId}/reporting/custom`;
  const mine = report.createdBy === ctx.userId || canManage(ctx.level);
  const title = describeReport(report.definition);
  const pinned = pinnedReportIds(shell.prefs).includes(report.id);
  return (
    <>
      <PageHeader
        title={report.name}
        description={title}
        eyebrow={<Link href={base} className="hover:text-ink">← Custom reports</Link>}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <ActionForm action={pinCustomReportAction.bind(null, subAccountId, report.id, !pinned)} successMessage={pinned ? "Taken off your dashboard." : "On your dashboard."}>
              <SubmitButton variant="secondary">{pinned ? "Remove from my dashboard" : "Show on my dashboard"}</SubmitButton>
            </ActionForm>
            <a href={`${base}/${report.id}/export`} className={buttonClass("secondary")}>Download CSV</a>
            <PrintReportButton />
            {mine ? (
              <>
                <Link href={`${base}/new?${new URLSearchParams({ id: report.id, ...customReportParams(report.definition) })}`} className={buttonClass("secondary")}>Edit</Link>
                <ActionForm action={deleteCustomReportAction.bind(null, subAccountId, report.id)}>
                  <SubmitButton variant="ghost" className="text-danger" confirm={`Delete the report "${report.name}"? Nothing else is deleted.`}>Delete</SubmitButton>
                </ActionForm>
              </>
            ) : null}
          </div>
        }
      />
      <Card data-custom-report="">
        <CardHeader title={title} description={result.money ? undefined : `${result.total.toLocaleString("en-IN")} in total`} />
        <CardBody>
          <ReportView result={result} title={title} />
        </CardBody>
      </Card>
    </>
  );
}
