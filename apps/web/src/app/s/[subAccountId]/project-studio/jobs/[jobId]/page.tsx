import { getJob, isImageKind, isStuckJob, JOB_KIND_LABELS, JOB_LABELS, jobUsage, mediaPublicUrl, NURTURE_PART_LABELS, NURTURE_PARTS, type ImageItem, type JobKind, type JobType } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { usd } from "@/components/ai-spend";
import { Badge, Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { ImageGrid } from "./image-grid";
import { JobActions } from "./job-actions";

export const metadata = { title: "Generator job" };
export const dynamic = "force-dynamic";

const STEP: Record<string, string> = { plan: "Planning the images", images: "Making and checking the images", draft: "Writing the draft", score: "Scoring against the playbook", rewrite: "Rewriting the weak parts", save: "Saving", sales: "Building the sales page", thank_you: "Building the thank-you page", done: "Finishing", pick: "Reading the feedback", revise_part: "Rewriting the parts the feedback touches" };

export default async function JobPage({ params }: { params: Promise<{ subAccountId: string; jobId: string }> }) {
  const { subAccountId, jobId } = await params;
  const ctx = await requireModule(subAccountId, "project_studio");
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) notFound();
  const { job, usage } = await asUser(async (tx) => ({ job: await getJob(tx, subAccountId, jobId), usage: await jobUsage(tx, jobId) }));
  if (!job) notFound();
  const state = job.state as { step?: string; score?: number; items?: ImageItem[]; batchNote?: string; batches?: unknown[]; parts?: Record<string, unknown>; todo?: string[] };
  const images = isImageKind(job.kind) ? (state.items ?? []) : null;
  const out = job.output as { itemId?: string; score?: number; weakSections?: string[]; notes?: string; salesPageId?: string; thankYouPageId?: string; counts?: Record<string, number> };
  const canGenerate = ctx.level === "platform_admin" || ctx.permissions.includes("project_studio.generate");
  const stuck = isStuckJob(job);
  const live = !stuck && ["queued", "running", "revising"].includes(job.status);
  return (
    <>
      {live ? <meta httpEquiv="refresh" content="8" /> : null}
      <PageHeader title={JOB_KIND_LABELS[job.kind as JobKind] ?? job.kind} description={`Started ${zoneTime(job.createdAt, ctx.subAccount.timezone)} · cost so far $${Number(job.costUsd).toFixed(2)}`} />
      <Card className="max-w-3xl">
        <CardBody className="space-y-3 text-sm">
          <p>
            {stuck ? (
              <Badge tone="danger">stuck</Badge>
            ) : (
              <Badge tone={job.status === "failed" ? "danger" : job.status === "needs_review" || job.status === "completed" ? "success" : "warning"}>{job.status.replace("_", " ")}</Badge>
            )}
            {live && state.step ? <span className="ml-2 text-muted">{STEP[state.step] ?? state.step}…</span> : null}
            {stuck ? <span className="ml-2 text-muted">It stopped after {job.attempts} tries. Retry carries on from where it left off; nothing it made is lost.</span> : null}
          </p>
          {job.error ? <p className="text-danger">{job.error}</p> : null}
          {job.kind === "nurture" && live ? (
            <ul className="space-y-0.5 text-xs text-muted">
              {NURTURE_PARTS.map((p) => (
                <li key={p}>
                  {state.parts?.[p] && !state.todo?.includes(p) ? "✓" : "○"} {NURTURE_PART_LABELS[p]}
                </li>
              ))}
            </ul>
          ) : null}
          {out.counts ? (
            <p className="text-ink">
              {out.counts.recovery} recovery emails · {out.counts.buyer} buyer emails · {out.counts.unlock} unlock messages · {out.counts.callBooking} call-booking messages · {out.counts.groupPosts} group posts
            </p>
          ) : null}
          {typeof out.score === "number" ? (
            <p className="text-ink">
              Playbook score: <strong>{out.score}</strong>
              {out.score < 90 ? <span className="text-warning"> (below 90: weak parts {out.weakSections?.join(", ") || "noted"}. {out.notes})</span> : null}
            </p>
          ) : null}
          {out.itemId ? (
            <p>
              <Link className="text-brand hover:underline" href={`/s/${subAccountId}/project-studio/${out.itemId}`}>
                Open the document to review, edit and send for review →
              </Link>
            </p>
          ) : null}
          {out.salesPageId ? (
            <p className="space-x-4">
              <Link className="text-brand hover:underline" href={`/s/${subAccountId}/pages/${out.salesPageId}`}>
                Sales page (draft) →
              </Link>
              {out.thankYouPageId ? (
                <Link className="text-brand hover:underline" href={`/s/${subAccountId}/pages/${out.thankYouPageId}`}>
                  Thank-you page (draft) →
                </Link>
              ) : null}
            </p>
          ) : null}
          {job.feedback ? <p className="text-muted">Last feedback: {job.feedback}</p> : null}
          {state.batches?.length ? <p className="text-muted">Waiting for the batch. Results arrive within 24 hours; this page updates on its own.</p> : null}
          {state.batchNote ? <p className="text-warning">{state.batchNote}</p> : null}
          {job.kind === "mockups" && (job.status === "needs_review" || job.status === "completed") && canGenerate ? (
            <p>
              <Link className="text-brand hover:underline" href={`/s/${subAccountId}/project-studio${job.funnelId ? `?funnel=${job.funnelId}` : ""}`}>
                Next: generate LMS banners from these mockups →
              </Link>
            </p>
          ) : null}
          {canGenerate && !images ? <JobActions subAccountId={subAccountId} jobId={jobId} status={job.status} stuck={stuck} /> : null}
          {canGenerate && images ? <JobActions subAccountId={subAccountId} jobId={jobId} status={job.status} stuck={stuck} cancelOnly /> : null}
        </CardBody>
      </Card>
      {usage.length ? (
        <Card className="mt-6 max-w-3xl">
          <CardHeader title="Cost breakdown" description={`${usage.length} calls · ${usd(usage.reduce((a, r) => a + r.cost, 0))} in total, charged to whoever started the job.`} />
          <details>
            <summary className="cursor-pointer px-5 py-3 text-sm text-brand">Show every call</summary>
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Step</th>
                    <th className={table.th}>Model</th>
                    <th className={`${table.th} text-right`}>Tokens in / out / cached</th>
                    <th className={`${table.th} text-right`}>Images</th>
                    <th className={`${table.th} text-right`}>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.map((r, i) => (
                    <tr key={i} className={table.row}>
                      <td className={table.td}>{JOB_LABELS[r.job_type as JobType] ?? r.job_type}</td>
                      <td className={table.td}>
                        <span className="font-mono text-xs">{r.model}</span>
                        {r.batch ? <Badge tone="neutral" className="ml-1">Batch</Badge> : null}
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{r.images ? "" : `${r.input_tokens.toLocaleString("en-IN")} / ${r.output_tokens.toLocaleString("en-IN")} / ${r.cache_read_tokens.toLocaleString("en-IN")}`}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{r.images ? `${r.images} (${r.quality ?? "medium"})` : ""}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{usd(r.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </Card>
      ) : null}
      {images ? (
        <div className="mt-6">
          <ImageGrid
            subAccountId={subAccountId}
            jobId={jobId}
            canAct={canGenerate && (job.status === "needs_review" || job.status === "completed")}
            images={images.map((i) => ({ key: i.key, label: i.label, title: i.title, status: i.status, url: i.path ? mediaPublicUrl(i.path) : null, w: i.w, h: i.h, quality: i.quality ?? null, issues: i.issues, hq: !!i.hq }))}
          />
        </div>
      ) : null}
    </>
  );
}
