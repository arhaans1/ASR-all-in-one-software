import { getPage, listPageVersions, type PageVersionKind } from "@asr/core";
import { ArrowLeft, History } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { restorePageVersionAction } from "./actions";

export const metadata = { title: "Version history" };

const KIND: Record<PageVersionKind, { label: string; tone: "success" | "neutral" | "brand" }> = {
  publish: { label: "Published", tone: "success" },
  save: { label: "Draft", tone: "neutral" },
  restore: { label: "Before a restore", tone: "brand" },
};

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/**
 * A page's earlier versions (docs/FUNNELS.md "Version history"): the draft before edits (at most one every 10 minutes),
 * each published copy and the draft before a restore, newest first. Restore copies one into the draft.
 */
export default async function PageVersionHistory({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) notFound();
  const { page, versions } = await asUser(async (tx) => ({
    page: await getPage(tx, subAccountId, pageId),
    versions: await listPageVersions(tx, subAccountId, pageId),
  }));
  if (!page) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/pages/${pageId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {page.title}
      </Link>
      <PageHeader
        title="Version history"
        description="Earlier versions of this page: the draft before your edits (one every 10 minutes at most) and each time it was published. The newest 50 are kept. Restoring copies a version into the draft; publish to put it live."
      />
      <div className="max-w-3xl">
        {versions.length === 0 ? (
          <EmptyState icon={History} title="No earlier versions yet">
            Versions appear once the page is edited or published.
          </EmptyState>
        ) : (
          <Card>
            <CardBody className="p-0">
              <ul className="divide-y divide-line" data-testid="page-versions">
                {versions.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">{when(v.kind === "publish" ? v.createdAt : v.savedAt)}</span>
                        <Badge tone={KIND[v.kind].tone}>{KIND[v.kind].label}</Badge>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted">
                        {v.summary}
                        {v.by ? ` · ${v.kind === "save" ? "replaced" : v.kind === "restore" ? "restored" : "published"} by ${v.by}` : ""}
                      </p>
                    </div>
                    <ActionForm action={restorePageVersionAction.bind(null, subAccountId, pageId, v.id)} className="contents">
                      <SubmitButton size="sm" variant="secondary" aria-label={`Restore the version from ${when(v.kind === "publish" ? v.createdAt : v.savedAt)}`} confirm="Replace the page's draft with this version? The current draft is kept in the history.">
                        Restore
                      </SubmitButton>
                    </ActionForm>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
