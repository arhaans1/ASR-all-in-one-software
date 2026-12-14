import {
  AB_GOALS,
  AB_MIN_VISITORS,
  abTestResults,
  abVerdict,
  formatMoney,
  getPage,
  goalCount,
  isHtmlPage,
  listAbTests,
  listPages,
  runningVariantPages,
  type AbGoal,
  type AbResults,
  type AbTest,
} from "@asr/core";
import { ArrowLeft, FlaskConical } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, PageHeader, SelectField, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { endAbTestAction, startAbTestAction, updateAbTestAction } from "./actions";
import { zoneTime } from "@/lib/zone-time";

export const metadata = { title: "A/B test" };

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const goalLabel = (g: AbGoal) => AB_GOALS.find((x) => x.key === g)?.label ?? g;

const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "numeric", year: "numeric" };

function money(revenue: Record<string, number>) {
  const parts = Object.entries(revenue).filter(([, v]) => v);
  return parts.length ? parts.map(([c, v]) => formatMoney(v, c)).join(" + ") : "-";
}

/** Split tests on one page: start one, see A against B, end it (optionally making B the page). */
export default async function SplitTestPage({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  const tz = ctx.subAccount.timezone;
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) notFound();
  const data = await asUser(async (tx) => {
    const page = await getPage(tx, subAccountId, pageId);
    if (!page) return null;
    const [tests, all, variants] = await Promise.all([listAbTests(tx, subAccountId, pageId), listPages(tx, subAccountId), runningVariantPages(tx, subAccountId)]);
    const results = new Map<string, AbResults>();
    for (const t of tests.slice(0, 10)) results.set(t.id, await abTestResults(tx, subAccountId, t.id));
    return { page, tests, all, variants, results };
  });
  if (!data) notFound();
  const { page, tests, all, variants, results } = data;
  const running = tests.find((t) => t.status === "running") ?? null;
  const past = tests.filter((t) => t.status === "ended");
  const html = isHtmlPage(page.content);
  const variantOf = variants.get(pageId);
  const runningPages = new Set([...variants.keys(), ...variants.values()]);
  const candidates = all.filter((p) => p.id !== pageId && p.isHtml === html && !runningPages.has(p.id));

  return (
    <>
      <Link href={`/s/${subAccountId}/pages/${pageId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {page.title}
      </Link>
      <PageHeader
        title="A/B test"
        description="Split the visitors of this page's web address between this page (A) and another version (B). Each visitor keeps the version they first saw, and the results count who then opted in, booked or bought."
      />
      <div className="max-w-4xl space-y-6">
        {variantOf ? (
          <Card>
            <CardBody>
              <p className="text-sm text-muted">
                This page is version B in a running test.{" "}
                <Link href={`/s/${subAccountId}/pages/${variantOf}/split-test`} className="text-brand hover:underline">
                  See the test
                </Link>
                .
              </p>
            </CardBody>
          </Card>
        ) : running ? (
          <RunningTest subAccountId={subAccountId} pageId={pageId} timeZone={tz} test={running} results={results.get(running.id)!} published={page.publishedAt !== null} />
        ) : (
          <Card>
            <CardHeader title="Start a test" description={page.publishedAt ? "Visitors are split from the moment you start." : "Publish this page first: tests split the visitors of a live page."} />
            <CardBody>
              <ActionForm action={startAbTestAction.bind(null, subAccountId, pageId)} className="space-y-4">
                <SelectField label="Version B" name="variantPageId" defaultValue="copy">
                  <option value="copy">A copy of this page (edit it, then publish it)</option>
                  {candidates.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} (/{p.slug}){p.publishedAt ? "" : ", not published"}
                    </option>
                  ))}
                </SelectField>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Share of visitors who see B (%)" name="splitPercent" type="number" min={1} max={99} defaultValue="50" />
                  <SelectField label="Goal" name="goal" defaultValue="opt_in">
                    {AB_GOALS.map((g) => (
                      <option key={g.key} value={g.key}>
                        {g.label}: {g.description.toLowerCase()}
                      </option>
                    ))}
                  </SelectField>
                </div>
                <SubmitButton>
                  <FlaskConical /> Start test
                </SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader title="Past tests" />
          {past.length ? (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Version B</th>
                    <th className={table.th}>Ran</th>
                    <th className={table.th}>Goal</th>
                    <th className={table.th}>A</th>
                    <th className={table.th}>B</th>
                    <th className={table.th}>Winner</th>
                  </tr>
                </thead>
                <tbody>
                  {past.map((t) => {
                    const r = results.get(t.id);
                    const rate = (v: "a" | "b") => (r && r[v].visitors ? `${pct(goalCount(r[v], t.goal) / r[v].visitors)} of ${r[v].visitors}` : "-");
                    return (
                      <tr key={t.id} className={table.row}>
                        <td className={table.td}>{t.variantTitle}</td>
                        <td className={table.td}>
                          {zoneTime(t.startedAt, tz, DAY)} to {t.endedAt ? zoneTime(t.endedAt, tz, DAY) : "-"}
                        </td>
                        <td className={table.td}>{goalLabel(t.goal)}</td>
                        <td className={table.td}>{rate("a")}</td>
                        <td className={table.td}>{rate("b")}</td>
                        <td className={table.td}>{t.winner ? t.winner.toUpperCase() : "None picked"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <EmptyState icon={FlaskConical} title="No finished tests yet">Finished tests and their results are kept here.</EmptyState>
            </CardBody>
          )}
        </Card>
      </div>
    </>
  );
}

function RunningTest({ subAccountId, pageId, timeZone, test, results, published }: { subAccountId: string; pageId: string; timeZone: string; test: AbTest; results: AbResults; published: boolean }) {
  const v = abVerdict({ visitors: results.a.visitors, conversions: goalCount(results.a, test.goal) }, { visitors: results.b.visitors, conversions: goalCount(results.b, test.goal) });
  const leader = v.rateB === v.rateA ? null : v.rateB > v.rateA ? "B" : "A";
  const verdict = v.winner
    ? `${v.winner.toUpperCase()} is winning with ${Math.round(v.confidence * 100)}% confidence${v.lift !== null ? ` (B ${v.lift >= 0 ? "+" : ""}${Math.round(v.lift * 100)}% against A)` : ""}.`
    : !v.enoughData
      ? `Keep it running: each version needs at least ${AB_MIN_VISITORS} visitors before calling a winner.`
      : leader
        ? `${leader} is ahead, but only with ${Math.round(v.confidence * 100)}% confidence (95% is needed). Keep it running.`
        : "No difference so far.";
  const rows: { label: string; value: (r: AbResults["a"]) => string }[] = [
    { label: "Visitors", value: (r) => String(r.visitors) },
    { label: "Opt-ins", value: (r) => `${r.optIns}${r.visitors ? ` (${pct(r.optIns / r.visitors)})` : ""}` },
    { label: "Bookings", value: (r) => `${r.bookings}${r.visitors ? ` (${pct(r.bookings / r.visitors)})` : ""}` },
    { label: "Buyers", value: (r) => `${r.buyers}${r.visitors ? ` (${pct(r.buyers / r.visitors)})` : ""}` },
    { label: "Sales", value: (r) => money(r.revenue) },
  ];
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            Running test <Badge tone="brand">Goal: {goalLabel(test.goal)}</Badge>
          </span>
        }
        description={`Started ${zoneTime(test.startedAt, timeZone, DAY)}. ${100 - test.splitPercent}% of new visitors see A, ${test.splitPercent}% see B.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <FormDialog trigger="Change" triggerVariant="secondary" plusIcon={false} title="Change the test" description="Visitors already split keep their version." action={updateAbTestAction.bind(null, subAccountId, pageId, test.id)} submitLabel="Save">
              <Field label="Share of visitors who see B (%)" name="splitPercent" type="number" min={1} max={99} defaultValue={String(test.splitPercent)} />
              <SelectField label="Goal" name="goal" defaultValue={test.goal}>
                {AB_GOALS.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.label}
                  </option>
                ))}
              </SelectField>
            </FormDialog>
            <FormDialog trigger="End test" triggerVariant="secondary" plusIcon={false} title="End the test" description="Everyone sees page A again. You can make B's design page A's: its address, funnel step and tracking stay." action={endAbTestAction.bind(null, subAccountId, pageId, test.id)} submitLabel="End test" submitVariant="danger">
              <SelectField label="Winner" name="winner" defaultValue={v.winner ?? ""}>
                <option value="">No winner</option>
                <option value="a">A: {"this page"}</option>
                <option value="b">B: {test.variantTitle}</option>
              </SelectField>
              <Checkbox name="promote" label="If B wins, copy B's design into this page" />
            </FormDialog>
          </div>
        }
      />
      <CardBody className="space-y-4">
        {!published ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">This page isn't published, so nobody is being split.</p> : null}
        {!test.variantPublished ? (
          <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">
            Version B isn&apos;t published yet, so everyone sees A.{" "}
            <Link href={`/s/${subAccountId}/pages/${test.variantPageId}`} className="underline">
              Edit and publish B
            </Link>
            .
          </p>
        ) : null}
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th} />
                <th className={table.th}>A: this page</th>
                <th className={table.th}>
                  B:{" "}
                  <Link href={`/s/${subAccountId}/pages/${test.variantPageId}`} className="text-brand hover:underline">
                    {test.variantTitle}
                  </Link>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className={table.row}>
                  <td className={`${table.td} text-muted`}>{r.label}</td>
                  <td className={table.td}>{r.value(results.a)}</td>
                  <td className={table.td}>{r.value(results.b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-sm">{verdict}</p>
        <p className="text-xs text-muted">
          Conversions are counted from each visitor&apos;s first view until the test ends, matched by the browser they visited with. Robots and link previews aren&apos;t counted.
        </p>
      </CardBody>
    </Card>
  );
}
