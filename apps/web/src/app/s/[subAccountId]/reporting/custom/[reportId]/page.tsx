import { canManage, customReportParams, describeReport, getCustomReport, runCustomReport } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { deleteCustomReportAction } from "../actions";
import { ReportView } from "../report-view";

export const metadata = { title: "Custom report" };

/** A saved custom report, counted now as the viewer (RLS), with CSV, Edit and Delete. */
export default async function CustomReportPage({ params }: { params: Promise<{ subAccountId: string; reportId: string }> }) {
  const { subAccountId, reportId } = await params;
  const ctx = await requireModule(subAccountId, "reporting");
  const report = await asUser((tx) => getCustomReport(tx, subAccountId, reportId));
  if (!report) notFound();
  const result = await asUser((tx) => runCustomReport(tx, subAccountId, report.definition));
  const base = `/s/${subAccountId}/reporting/custom`;
  const mine = report.createdBy === ctx.userId || canManage(ctx.level);
  const title = describeReport(report.definition);
  return (
    <>
      <PageHeader
        title={report.name}
        description={title}
        eyebrow={<Link href={base} className="hover:text-ink">← Custom reports</Link>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <a href={`${base}/${report.id}/export`} className={buttonClass("secondary")}>Download CSV</a>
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
