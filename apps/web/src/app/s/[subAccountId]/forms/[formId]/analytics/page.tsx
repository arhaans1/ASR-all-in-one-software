import { formConversion, formStats, getForm, pickedDates } from "@asr/core";
import { formSteps } from "@asr/core/form-steps";
import { FormTabs } from "../form-tabs";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { DailyBars, StatTile } from "@/components/charts";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";
import { PrintReportButton } from "@/components/print-report-button";

export const metadata = { title: "Form analytics" };
const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

/** A form's views, starts, submissions and step drop-off (docs/FORMS.md "Analytics"). */
export default async function FormAnalyticsPage({ params, searchParams }: { params: Promise<{ subAccountId: string; formId: string }>; searchParams: Promise<DateSearch> }) {
  const { subAccountId, formId } = await params;
  const validId = /^[0-9a-f-]{36}$/i.test(formId);
  // The form and its numbers load while the access check runs (RLS applies).
  const loaded = startReport(subAccountId, await searchParams, (range) =>
    validId
      ? asUser(async (tx) => {
          const form = await getForm(tx, subAccountId, formId);
          if (!form) return null;
          const steps = formSteps(form.fields, {}, form.settings.layout);
          return { form, steps, stats: await formStats(tx, subAccountId, formId, range, steps.length) };
        })
      : Promise.resolve(null),
  );
  await requireModule(subAccountId, "funnels");
  if (!validId) notFound();
  const { data, dates } = await loaded();
  if (!data) notFound();
  const { form, steps, stats: s } = data;
  const base = `/s/${subAccountId}/forms/${formId}/analytics`;
  const top = Math.max(1, s.visitors);

  return (
    <>
      <Link href={`/s/${subAccountId}/forms/${formId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {form.name}
      </Link>
      <PageHeader
        title="Analytics"
        description={`How many people saw “${form.name}”, started it and sent it.`}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      <FormTabs subAccountId={subAccountId} formId={formId} current="/analytics" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-form-stats="">
        <StatTile label="Views" value={num(s.views)} hint={`${num(s.visitors)} ${s.visitors === 1 ? "person" : "people"}`} />
        <StatTile label="Started" value={num(s.starts)} hint={`${pct(s.visitors ? s.starts / s.visitors : null)} of people who saw it`} />
        <StatTile label="Submissions" value={num(s.submissions)} hint={s.submittedVisitors ? `${num(s.submittedVisitors)} of them by people counted here` : "Every one received"} />
        <StatTile label="Conversion" value={pct(formConversion(s))} hint="Submissions out of people who saw it" />
      </div>
      <Card className="mt-6">
        <CardHeader title="People and submissions per day" />
        <CardBody className="space-y-6">
          <DailyBars points={s.byDay.map((d) => ({ day: d.day, value: d.visitors }))} format={num} label="People who saw the form per day" />
          <DailyBars points={s.byDay.map((d) => ({ day: d.day, value: d.submissions }))} format={num} label="Submissions per day" />
        </CardBody>
      </Card>
      {steps.length > 1 ? (
        <Card className="mt-6" data-form-steps="">
          <CardHeader title="Step by step" description="How many people reached each step, and how many sent the form. The biggest drop shows where people give up." />
          <CardBody>
            {s.visitors === 0 ? (
              <EmptyState title="No visitors in this range">Share the form or add it to a page; the numbers show here.</EmptyState>
            ) : (
              <ol className="space-y-3">
                {[...s.steps.map((x, i) => ({ key: `s${x.step}`, label: `Step ${x.step}${steps[i]?.title ? `: ${steps[i]!.title}` : ""}`, value: x.reached })), { key: "sent", label: "Sent", value: s.submittedVisitors }].map((row) => (
                  <li key={row.key} data-step-row={row.label}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="font-medium text-ink">{row.label}</span>
                      <span className="tabular-nums">
                        {num(row.value)} <span className="text-xs text-muted">{pct(row.value / top)}</span>
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-muted">
                      <div className="h-full rounded-full bg-brand" style={{ width: `${Math.round((row.value / top) * 100)}%` }} />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </CardBody>
        </Card>
      ) : null}
      <p className="mt-6 text-xs text-muted">
        Views, starts and steps are counted by the form itself (each person once a day per form, kept 100 days); submissions are every one received, including forms sent without it (an old embed or the API), so conversion can pass 100%. Previews and the form builder don&apos;t count.
      </p>
    </>
  );
}
