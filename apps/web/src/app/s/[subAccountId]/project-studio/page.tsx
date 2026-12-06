import { budgetStatus, getCamInputs, getSubAccountRouting, isStuckJob, listFunnels, listJobs, listStudioItems } from "@asr/core";
import { PenTool } from "lucide-react";
import Link from "next/link";
import { BudgetBanner } from "@/components/ai-spend";
import { Badge, ButtonLink, Card, EmptyState, formatDate, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { DriveDocsImport } from "@/components/drive-import";
import { Generators } from "./generators";
import { NewStudioItem } from "./new-item";

export const metadata = { title: "Project Studio" };
const STATUS = { draft: ["Draft", "neutral"], in_review: ["In review", "warning"], changes_requested: ["Changes requested", "danger"], approved: ["Approved", "success"] } as const;

export default async function ProjectStudioPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ funnel?: string }> }) {
  const { subAccountId } = await params;
  const wanted = (await searchParams).funnel;
  // Started while the access check runs (RLS applies). The image routing is found from the client account, in its
  // own transaction so it runs alongside the rest instead of waiting for the access check.
  const routing = startLoading(asUser(async (tx) => (await getSubAccountRouting(tx, subAccountId)).image.provider));
  const load = startLoading(
    asUser(async (tx) => {
      const funnels = await listFunnels(tx, subAccountId).catch(() => []);
      const funnelId = funnels.find((f) => f.id === wanted)?.id ?? funnels.find((f) => f.type === "cam")?.id ?? null;
      return {
        items: (await listStudioItems(tx, subAccountId)).filter((i) => i.itemType !== "cam_brief"),
        funnels,
        jobs: await listJobs(tx, subAccountId),
        cam: { funnelId, ...(await getCamInputs(tx, subAccountId, funnelId)) },
        budget: await budgetStatus(tx, subAccountId).catch(() => null),
      };
    }),
  );
  const ctx = await requireModule(subAccountId, "project_studio");
  const has = (k: string) => ctx.level === "platform_admin" || ctx.permissions.includes(`project_studio.${k}`);
  const [{ items, funnels, jobs, cam, budget }, imageProvider] = await Promise.all([load(), routing()]);
  const canEdit = ctx.permissions.includes("project_studio.edit") || ctx.level === "platform_admin";
  const add = canEdit ? <NewStudioItem subAccountId={subAccountId} /> : null;
  const actions = (
    <div className="flex items-center gap-2">
      <ButtonLink href={`/s/${subAccountId}/project-studio/spend`} variant="secondary" size="sm">
        AI spend
      </ButtonLink>
      {canEdit ? <DriveDocsImport subAccountId={subAccountId} /> : null}
      {add}
    </div>
  );
  return (
    <>
      <PageHeader title="Project Studio" description={`Drafts and reviews for ${ctx.subAccount.name}. Send work for review; only approved versions are used to build pages and automations.`} actions={actions} />
      {budget?.cap != null && budget.warn ? <BudgetBanner items={[{ name: ctx.subAccount.name, spend: budget.spend, cap: budget.cap }]} /> : null}
      <Generators
        subAccountId={subAccountId}
        funnels={funnels.map((f) => ({ id: f.id, name: f.name, type: f.type }))}
        funnelId={cam.funnelId}
        inputs={cam.inputs}
        jobs={jobs.map((j) => ({ id: j.id, kind: j.kind, status: isStuckJob(j) ? "stuck" : j.status, costUsd: j.costUsd, itemId: j.itemId, funnelId: j.funnelId, error: j.error, createdAt: j.createdAt.toISOString() }))}
        canGenerate={has("generate")}
        canEdit={has("edit")}
        imageProvider={imageProvider}
      />
      {items.length === 0 ? (
        <EmptyState icon={PenTool} title="Nothing here yet" action={add}>
          {canEdit ? "Start a draft, then send it to the client for review." : "Work sent for your review will appear here."}
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {items.map((i) => {
              const [label, tone] = STATUS[i.status as keyof typeof STATUS] ?? STATUS.draft;
              return (
                <li key={i.id}>
                  <Link href={`/s/${subAccountId}/project-studio/${i.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-muted">
                    <span className="font-medium text-ink">{i.title}</span>
                    <span className="flex items-center gap-3 text-xs text-muted">
                      {i.approvedReviewId && i.status !== "approved" ? <Badge tone="success">Has an approved version</Badge> : null}
                      <Badge tone={tone}>{label}</Badge>
                      {formatDate(i.updatedAt)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
