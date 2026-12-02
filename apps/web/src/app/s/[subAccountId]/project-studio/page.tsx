import { listStudioItems } from "@asr/core";
import { PenTool } from "lucide-react";
import Link from "next/link";
import { Badge, Card, EmptyState, formatDate, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { NewStudioItem } from "./new-item";

export const metadata = { title: "Project Studio" };
const STATUS = { draft: ["Draft", "neutral"], in_review: ["In review", "warning"], changes_requested: ["Changes requested", "danger"], approved: ["Approved", "success"] } as const;

export default async function ProjectStudioPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "project_studio");
  const items = await asUser((tx) => listStudioItems(tx, subAccountId));
  const canEdit = ctx.permissions.includes("project_studio.edit") || ctx.level === "platform_admin";
  const add = canEdit ? <NewStudioItem subAccountId={subAccountId} /> : null;
  return (
    <>
      <PageHeader title="Project Studio" description={`Drafts and reviews for ${ctx.subAccount.name}. Send work for review; only approved versions are used to build pages and automations.`} actions={add} />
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
