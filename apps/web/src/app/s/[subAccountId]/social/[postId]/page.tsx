import { getSocialPost, getSocialSettings, listSocialAccounts, SOCIAL_APPROVAL_LABELS, SOCIAL_PLATFORM_LABELS, SOCIAL_STATUS_LABELS } from "@asr/core";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { notFound } from "next/navigation";
import { Badge, ButtonLink, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { SocialComposer } from "../composer";
import { canScheduleSocial } from "../permissions";
import { fmtCount, InsightStats } from "../insights-view";
import { ApprovalButtons, DeletePostButton, RefreshInsightsButton, RetryButton } from "../social-buttons";

export const metadata = { title: "Social post" };

const TONE = { draft: "neutral", pending_approval: "warning", scheduled: "brand", publishing: "brand", posted: "success", partial: "warning", failed: "danger" } as const;
const TARGET_LABEL: Record<string, string> = { pending: "Waiting", publishing: "Publishing", posted: "Posted", failed: "Failed" };
const TARGET_TONE = { pending: "neutral", publishing: "brand", posted: "success", failed: "danger" } as const;

export default async function SocialPostPage({ params }: { params: Promise<{ subAccountId: string; postId: string }> }) {
  const { subAccountId, postId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(postId)) notFound();
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      post: await getSocialPost(tx, subAccountId, postId),
      accounts: await listSocialAccounts(tx, subAccountId),
      settings: await getSocialSettings(tx, subAccountId),
    })),
  );
  const ctx = await requireModule(subAccountId, "social");
  const perms = ctx.level === "platform_admin" ? null : ctx.permissions;
  const can = (k: string) => !perms || perms.includes(k);
  const { post, accounts, settings } = await load();
  if (!post) notFound();
  const fmt = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: ctx.subAccount.timezone });
  const editable = can("social.create") && ["draft", "pending_approval", "scheduled", "failed"].includes(post.status);
  const override = ctx.level === "agency_owner" || ctx.level === "agency_staff" || ctx.level === "platform_admin";
  const failed = post.targets.some((t) => t.status === "failed");
  return (
    <div className="space-y-4">
      <PageHeader
        title="Social post"
        description={post.scheduledAt ? `${post.status === "posted" ? "Posted" : "For"} ${fmt.format(new Date(post.publishedAt ?? post.scheduledAt))} (${ctx.subAccount.timezone})` : "No date yet"}
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/social`} variant="secondary" size="sm">
              <ArrowLeft /> Planner
            </ButtonLink>
            {can("social.create") && post.status !== "publishing" ? <DeletePostButton subAccountId={subAccountId} postId={post.id} /> : null}
          </>
        }
      />
      <Card>
        <CardHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone={TONE[post.status]}>{SOCIAL_STATUS_LABELS[post.status]}</Badge>
              {post.approvalStatus !== "none" ? <Badge tone={post.approvalStatus === "rejected" ? "danger" : post.approvalStatus === "pending" ? "warning" : "success"}>{SOCIAL_APPROVAL_LABELS[post.approvalStatus] ?? post.approvalStatus}</Badge> : null}
            </span>
          }
          description={post.approvalNote ? `Note from the reviewer: ${post.approvalNote}` : undefined}
        />
        <CardBody className="space-y-3">
          {post.status === "pending_approval" && can("social.approve") ? <ApprovalButtons subAccountId={subAccountId} postId={post.id} override={override} /> : null}
          {post.targets.length ? (
            <ul className="divide-y divide-line">
              {post.targets.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-ink">{t.accountName}</span> <span className="text-xs text-muted">{SOCIAL_PLATFORM_LABELS[t.platform]}</span>
                    {t.lastError && t.status !== "posted" ? <span className="block text-xs text-danger">{t.lastError}</span> : null}
                    {t.commentStatus === "failed" ? <span className="block text-xs text-warning">The first comment couldn&apos;t be added.</span> : null}
                  </span>
                  {t.attempts > 1 && t.status !== "posted" ? <span className="text-xs text-muted">{t.attempts} tries</span> : null}
                  <Badge tone={TARGET_TONE[t.status as keyof typeof TARGET_TONE] ?? "neutral"}>{TARGET_LABEL[t.status] ?? t.status}</Badge>
                  {t.permalink ? (
                    <a href={t.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-brand hover:underline">
                      View <ExternalLink className="size-3" />
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No accounts picked yet.</p>
          )}
          {failed && can("social.create") && (post.status === "failed" || post.status === "partial") ? <RetryButton subAccountId={subAccountId} postId={post.id} /> : null}
        </CardBody>
      </Card>
      {post.targets.some((t) => t.status === "posted") ? (
        <Card>
          <CardHeader
            title="Insights"
            description="Reach, impressions and engagement as Meta reports them (refreshed hourly for the first 2 days, then less often). Some numbers aren't available for every post type."
            actions={<RefreshInsightsButton subAccountId={subAccountId} postId={post.id} />}
          />
          <CardBody className="space-y-4">
            {post.targets
              .filter((t) => t.status === "posted")
              .map((t) => (
                <div key={t.id} className="space-y-2">
                  <p className="text-sm">
                    <span className="font-medium text-ink">{t.accountName}</span> <span className="text-xs text-muted">{SOCIAL_PLATFORM_LABELS[t.platform]}</span>
                    {typeof t.followersCount === "number" ? <span className="text-xs text-muted"> · {fmtCount(t.followersCount)} followers</span> : null}
                    {t.insightsAt ? <span className="text-xs text-muted"> · updated {fmt.format(new Date(t.insightsAt))}</span> : null}
                  </p>
                  <InsightStats insights={t.insights} />
                </div>
              ))}
          </CardBody>
        </Card>
      ) : null}
      {editable ? (
        <SocialComposer subAccountId={subAccountId} accounts={accounts} post={post} requireApproval={settings.requireApproval} canSchedule={canScheduleSocial(perms, settings.requireApproval)} />
      ) : (
        <Card>
          <CardBody className="space-y-2 text-sm">
            <p className="whitespace-pre-wrap text-ink">{post.body || <span className="text-muted">(no text)</span>}</p>
            {post.media.length ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {post.media.map((m) =>
                  m.kind === "video" ? (
                    <video key={m.path} src={m.url} controls preload="metadata" className="aspect-square w-full rounded-lg bg-surface-muted object-cover" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={m.path} src={m.url} alt="" className="aspect-square w-full rounded-lg bg-surface-muted object-cover" />
                  ),
                )}
              </div>
            ) : null}
            {post.firstComment ? <p className="text-xs text-muted">First comment: {post.firstComment}</p> : null}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
