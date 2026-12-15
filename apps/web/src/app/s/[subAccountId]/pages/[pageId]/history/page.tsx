import { comparePageVersions, getPage, listPageVersions, UserFacingError, type PageVersionKind } from "@asr/core";
import { ArrowLeft, History } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { restorePageVersionAction } from "./actions";
import { CompareView, when } from "./compare-view";

export const metadata = { title: "Version history" };

const KIND: Record<PageVersionKind, { label: string; tone: "success" | "neutral" | "brand" }> = {
  publish: { label: "Published", tone: "success" },
  save: { label: "Draft", tone: "neutral" },
  restore: { label: "Before a restore", tone: "brand" },
};

const UUID = /^[0-9a-f-]{36}$/i;
const ref = (v: string | string[] | undefined) => (typeof v === "string" && (v === "draft" || v === "live" || UUID.test(v)) ? v : null);

/**
 * A page's earlier versions (docs/FUNNELS.md "Version history"): the draft before edits (at most one every 10 minutes),
 * each published copy and the draft before a restore, newest first. Restore copies one into the draft. "What changed"
 * (`?from=&to=`: version ids, "draft" or "live") lists the parts added, removed, moved and changed between two of them.
 */
export default async function PageVersionHistory({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string; pageId: string }>;
  searchParams: Promise<{ from?: string | string[]; to?: string | string[] }>;
}) {
  const { subAccountId, pageId } = await params;
  const sp = await searchParams;
  await requireModule(subAccountId, "funnels");
  if (!UUID.test(pageId)) notFound();
  const from = ref(sp.from);
  const to = ref(sp.to);
  const { page, versions, compared, compareError } = await asUser(async (tx) => {
    const page = await getPage(tx, subAccountId, pageId);
    const versions = page ? await listPageVersions(tx, subAccountId, pageId) : [];
    let compared: Awaited<ReturnType<typeof comparePageVersions>> | null = null;
    let compareError: string | null = null;
    if (page && from && to) {
      try {
        compared = await comparePageVersions(tx, subAccountId, pageId, from, to);
      } catch (e) {
        if (!(e instanceof UserFacingError)) throw e;
        compareError = e.message;
      }
    }
    return { page, versions, compared, compareError };
  });
  if (!page) notFound();
  const base = `/s/${subAccountId}/pages/${pageId}/history`;
  const at = (v: (typeof versions)[number]) => (v.kind === "publish" ? v.createdAt : v.savedAt);
  const live = !!page.publishedContent;
  return (
    <>
      <Link href={`/s/${subAccountId}/pages/${pageId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {page.title}
      </Link>
      <PageHeader
        title="Version history"
        description="Earlier versions of this page: the draft before your edits (one every 10 minutes at most) and each time it was published. The newest 50 are kept. What changed lists the parts added, removed, moved and changed between two versions. Restoring copies a version into the draft; publish to put it live."
      />
      <div className="max-w-3xl">
        {compared ? <CompareView from={compared.from} to={compared.to} diff={compared.diff} closeHref={base} /> : null}
        {compareError ? (
          <p role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
            {compareError}
          </p>
        ) : null}
        {versions.length === 0 ? (
          <EmptyState icon={History} title="No earlier versions yet">
            Versions appear once the page is edited or published.
          </EmptyState>
        ) : (
          <>
            {/* Any two: a plain GET form, so the comparison has its own address. */}
            <form action={base} method="get" className="mb-4 flex flex-wrap items-end gap-2 text-sm" aria-label="Compare two versions">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted">From</span>
                <select name="from" defaultValue={from ?? versions[0]!.id} className="h-9 rounded-md border border-line bg-surface px-2 text-sm">
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {KIND[v.kind].label} · {when(at(v))}
                    </option>
                  ))}
                  {live ? <option value="live">Live page</option> : null}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted">To</span>
                <select name="to" defaultValue={to ?? "draft"} className="h-9 rounded-md border border-line bg-surface px-2 text-sm">
                  <option value="draft">Current draft</option>
                  {live ? <option value="live">Live page</option> : null}
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {KIND[v.kind].label} · {when(at(v))}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" size="md" variant="secondary">
                Compare
              </Button>
            </form>
            <Card>
              <CardBody className="p-0">
                <ul className="divide-y divide-line" data-testid="page-versions">
                  {versions.map((v, i) => {
                    // The change it made: from the version before it (older) to it.
                    const older = versions[i + 1];
                    return (
                      <li key={v.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-ink">{when(at(v))}</span>
                            <Badge tone={KIND[v.kind].tone}>{KIND[v.kind].label}</Badge>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-muted">
                            {v.summary}
                            {v.by ? ` · ${v.kind === "save" ? "replaced" : v.kind === "restore" ? "restored" : "published"} by ${v.by}` : ""}
                          </p>
                          <p className="mt-1 flex flex-wrap gap-3 text-xs">
                            {older ? (
                              <Link href={`${base}?from=${older.id}&to=${v.id}`} className="text-brand hover:underline" aria-label={`What changed in the version from ${when(at(v))}`}>
                                What changed
                              </Link>
                            ) : null}
                            <Link href={`${base}?from=${v.id}&to=draft`} className="text-brand hover:underline" aria-label={`Compare the version from ${when(at(v))} with the current draft`}>
                              Compare with the draft
                            </Link>
                          </p>
                        </div>
                        <ActionForm action={restorePageVersionAction.bind(null, subAccountId, pageId, v.id)} className="contents">
                          <SubmitButton size="sm" variant="secondary" aria-label={`Restore the version from ${when(at(v))}`} confirm="Replace the page's draft with this version? The current draft is kept in the history.">
                            Restore
                          </SubmitButton>
                        </ActionForm>
                      </li>
                    );
                  })}
                </ul>
              </CardBody>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
