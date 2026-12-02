import { getJob, isImageKind, JOB_KIND_LABELS, mediaPublicUrl, type ImageItem, type JobKind } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardBody, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { ImageGrid } from "./image-grid";
import { JobActions } from "./job-actions";

export const metadata = { title: "Generator job" };
export const dynamic = "force-dynamic";

const STEP: Record<string, string> = { plan: "Planning the images", images: "Making and checking the images", draft: "Writing the draft", score: "Scoring against the playbook", rewrite: "Rewriting the weak parts", save: "Saving", sales: "Building the sales page", thank_you: "Building the thank-you page", done: "Finishing" };

export default async function JobPage({ params }: { params: Promise<{ subAccountId: string; jobId: string }> }) {
  const { subAccountId, jobId } = await params;
  const ctx = await requireModule(subAccountId, "project_studio");
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) notFound();
  const job = await asUser((tx) => getJob(tx, subAccountId, jobId));
  if (!job) notFound();
  const state = job.state as { step?: string; score?: number; items?: ImageItem[]; batchNote?: string; batches?: unknown[] };
  const images = isImageKind(job.kind) ? (state.items ?? []) : null;
  const out = job.output as { itemId?: string; score?: number; weakSections?: string[]; notes?: string; salesPageId?: string; thankYouPageId?: string };
  const canGenerate = ctx.level === "platform_admin" || ctx.permissions.includes("project_studio.generate");
  const live = ["queued", "running", "revising"].includes(job.status);
  return (
    <>
      {live ? <meta httpEquiv="refresh" content="8" /> : null}
      <PageHeader title={JOB_KIND_LABELS[job.kind as JobKind] ?? job.kind} description={`Started ${job.createdAt.toLocaleString("en-IN")} · cost so far $${Number(job.costUsd).toFixed(2)}`} />
      <Card className="max-w-3xl">
        <CardBody className="space-y-3 text-sm">
          <p>
            <Badge tone={job.status === "failed" ? "danger" : job.status === "needs_review" || job.status === "completed" ? "success" : "warning"}>{job.status.replace("_", " ")}</Badge>
            {live && state.step ? <span className="ml-2 text-muted">{STEP[state.step] ?? state.step}…</span> : null}
          </p>
          {job.error ? <p className="text-danger">{job.error}</p> : null}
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
          {canGenerate && !images ? <JobActions subAccountId={subAccountId} jobId={jobId} status={job.status} /> : null}
          {canGenerate && images ? <JobActions subAccountId={subAccountId} jobId={jobId} status={job.status} cancelOnly /> : null}
        </CardBody>
      </Card>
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
