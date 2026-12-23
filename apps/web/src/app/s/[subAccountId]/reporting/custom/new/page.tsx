import {
  APPOINTMENT_STATUS_OPTIONS,
  DEAL_STATUS_OPTIONS,
  REPORT_CHARTS,
  REPORT_GROUPS,
  REPORT_SOURCES,
  SOURCE_GROUPS,
  VALUE_SOURCES,
  canManage,
  customReportFromParams,
  customReportParams,
  describeReport,
  getCustomReport,
  listCalendars,
  listPipelines,
  listProducts,
  pickedDates,
  resolveDateRange,
  runCustomReport,
  visibleModules,
  type ReportSource,
} from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DateRangeInput } from "@/components/date-range-picker";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { saveCustomReportAction } from "../actions";
import { AutoSelect } from "../auto-select";
import { ReportView } from "../report-view";

export const metadata = { title: "Custom report" };
const STATUS = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace("_", "-");

/**
 * The custom report builder (docs/REPORTING.md "Custom reports"). The fields are a GET form, so the preview below is
 * the real report as you'd save it (counted as you, RLS); "Save report" stores the definition. `?id=` edits one.
 */
export default async function CustomReportBuilder({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "reporting");
  const editing = sp.id ? await asUser((tx) => getCustomReport(tx, subAccountId, sp.id!)) : null;
  if (sp.id && (!editing || (editing.createdBy !== ctx.userId && !canManage(ctx.level)))) notFound();
  // Opening an edit link without fields starts from the saved report.
  const d = customReportFromParams(editing && !sp.source ? customReportParams(editing.definition) : sp);
  const visible = new Set(visibleModules(ctx.level, ctx.modules).map((m) => m.key));
  const sources = (Object.keys(REPORT_SOURCES) as ReportSource[]).filter((s) => canManage(ctx.level) || visible.has(REPORT_SOURCES[s].module));
  const [result, pipelines, calendars, products] = await asUser(async (tx) => [
    await runCustomReport(tx, subAccountId, d),
    d.source === "deals" ? await listPipelines(tx, subAccountId) : [],
    d.source === "appointments" ? await listCalendars(tx, subAccountId) : [],
    d.source === "payments" ? await listProducts(tx, subAccountId) : [],
  ] as const);
  const base = `/s/${subAccountId}/reporting/custom`;
  const title = describeReport(d);
  const hidden = Object.entries(customReportParams(d));
  return (
    <>
      <PageHeader
        title={editing ? `Edit ${editing.name}` : "New custom report"}
        description="Pick what to count and how to group it. The preview updates as you go."
        eyebrow={<Link href={editing ? `${base}/${editing.id}` : base} className="hover:text-ink">← {editing ? editing.name : "Custom reports"}</Link>}
      />
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <Card>
          <CardBody>
            <form method="get" className="space-y-4" data-report-builder="">
              {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
              <AutoSelect label="Data" name="source" defaultValue={d.source}>
                {sources.map((s) => <option key={s} value={s}>{REPORT_SOURCES[s].label}</option>)}
              </AutoSelect>
              <AutoSelect label="Measure" name="measure" defaultValue={d.measure}>
                <option value="count">How many</option>
                {VALUE_SOURCES.includes(d.source) ? <option value="value">{d.source === "payments" ? "Amount received" : "Deal value"}</option> : null}
              </AutoSelect>
              <AutoSelect label="Group by" name="groupBy" defaultValue={d.groupBy}>
                {SOURCE_GROUPS[d.source].map((g) => <option key={g} value={g}>{REPORT_GROUPS[g]}</option>)}
              </AutoSelect>
              <AutoSelect label="Show as" name="chart" defaultValue={d.chart}>
                {Object.entries(REPORT_CHARTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </AutoSelect>
              <div>
                <span className="mb-1.5 block text-sm font-medium text-ink">Dates</span>
                <DateRangeInput submit value={pickedDates(resolveDateRange(d, { tz: ctx.subAccount.timezone || "Asia/Kolkata" }))} align="start" className="w-full justify-between" />
              </div>
              {d.source === "deals" ? (
                <>
                  <AutoSelect label="Pipeline" name="pipelineId" defaultValue={d.filters.pipelineId ?? ""}>
                    <option value="">All pipelines</option>
                    {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </AutoSelect>
                  <AutoSelect label="Deal status" name="dealStatus" defaultValue={d.filters.dealStatus ?? ""}>
                    <option value="">Any status</option>
                    {DEAL_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{STATUS(s)}</option>)}
                  </AutoSelect>
                </>
              ) : null}
              {d.source === "appointments" ? (
                <>
                  <AutoSelect label="Calendar" name="calendarId" defaultValue={d.filters.calendarId ?? ""}>
                    <option value="">All calendars</option>
                    {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </AutoSelect>
                  <AutoSelect label="Appointment status" name="appointmentStatus" defaultValue={d.filters.appointmentStatus ?? ""}>
                    <option value="">Any status</option>
                    {APPOINTMENT_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{STATUS(s)}</option>)}
                  </AutoSelect>
                </>
              ) : null}
              {d.source === "payments" ? (
                <AutoSelect label="Product" name="productId" defaultValue={d.filters.productId ?? ""}>
                  <option value="">All products</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </AutoSelect>
              ) : null}
              {d.source === "contacts" ? <Field label="Only contacts tagged" name="tag" defaultValue={d.filters.tag ?? ""} maxLength={100} placeholder="Any tag" /> : null}
              <button type="submit" className={buttonClass("secondary", "md", "w-full")}>Preview</button>
            </form>
          </CardBody>
        </Card>
        <div className="space-y-6">
          <Card data-report-preview="">
            <CardHeader title="Preview" description={title} />
            <CardBody>
              <ReportView result={result} title={title} />
            </CardBody>
          </Card>
          <Card>
            <CardBody>
              <ActionForm action={saveCustomReportAction.bind(null, subAccountId)}>
                {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
                {hidden.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Report name" name="name" required maxLength={120} defaultValue={editing?.name ?? ""} placeholder={title.slice(0, 120)} className="min-w-64 flex-1" />
                  <SubmitButton>{editing ? "Save changes" : "Save report"}</SubmitButton>
                </div>
              </ActionForm>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
