import { countSocialApprovals, listSocialAccounts, listSocialPosts } from "@asr/core";
import { BarChart3, Plus, Rss, Settings2, Upload } from "lucide-react";
import { ButtonLink, PageHeader } from "@/components/ui";
import { plannerAnchor } from "@/lib/planner-anchor";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { PlannerCalendar, type PlannerView } from "./planner-calendar";

export const metadata = { title: "Social planner" };

const DAY = 86400_000;

/** The range the server loads for a view (a day wider on each side: the browser shows it in its own time zone). */
function rangeFor(view: PlannerView, anchor: Date) {
  const y = anchor.getUTCFullYear();
  const m = anchor.getUTCMonth();
  if (view === "month") {
    const first = Date.UTC(y, m, 1);
    const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY;
    return { from: new Date(start - DAY), to: new Date(start + 43 * DAY) };
  }
  if (view === "week") {
    const day = Date.UTC(y, m, anchor.getUTCDate());
    const start = day - ((anchor.getUTCDay() + 6) % 7) * DAY;
    return { from: new Date(start - DAY), to: new Date(start + 8 * DAY) };
  }
  const day = Date.UTC(y, m, anchor.getUTCDate());
  return { from: new Date(day - 7 * DAY), to: new Date(day + 31 * DAY) };
}

export default async function SocialPlannerPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ view?: string; date?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const view: PlannerView = sp.view === "week" || sp.view === "list" ? sp.view : "month";
  const anchor = plannerAnchor(sp.date);
  const range = rangeFor(view, anchor);
  // Started while the access check runs (RLS applies).
  const data = startLoading(
    asUser(async (tx) => ({
      posts: await listSocialPosts(tx, subAccountId, { ...range, undated: true }),
      accounts: await listSocialAccounts(tx, subAccountId),
      approvals: await countSocialApprovals(tx, subAccountId),
    })),
  );
  const ctx = await requireModule(subAccountId, "social");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const { posts, accounts, approvals } = await data();
  const base = `/s/${subAccountId}/social`;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Social planner"
        description="Plan, approve and schedule Facebook and Instagram posts. Drag a post to another day to move it."
        actions={
          <>
            <ButtonLink href={`${base}/insights`} variant="secondary" size="sm">
              <BarChart3 /> Insights
            </ButtonLink>
            <ButtonLink href={`${base}/accounts`} variant="secondary" size="sm">
              <Settings2 /> Accounts{accounts.length ? ` (${accounts.length})` : ""}
            </ButtonLink>
            {can("social.create") ? (
              <ButtonLink href={`${base}/import`} variant="secondary" size="sm">
                <Upload /> Bulk upload
              </ButtonLink>
            ) : null}
            <ButtonLink href={`${base}/feeds`} variant="secondary" size="sm">
              <Rss /> RSS feeds
            </ButtonLink>
            {can("social.create") ? (
              <ButtonLink href={`${base}/new`} size="sm">
                <Plus /> New post
              </ButtonLink>
            ) : null}
          </>
        }
      />
      {!accounts.length ? (
        <p className="rounded-lg border border-dashed border-line bg-surface p-4 text-sm text-muted">
          No Facebook Page or Instagram account is connected yet. {can("social.manage") ? <a className="font-medium text-brand hover:underline" href={`${base}/accounts`}>Connect one</a> : "Ask an admin to connect one"} to start
          scheduling. You can still write drafts.
        </p>
      ) : null}
      {approvals ? (
        <p className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-ink">
          {approvals === 1 ? "1 post is" : `${approvals} posts are`} waiting for approval. They&apos;re marked in the calendar.
        </p>
      ) : null}
      <PlannerCalendar subAccountId={subAccountId} posts={posts} view={view} anchor={anchor.toISOString().slice(0, 10)} canMove={can("social.create")} />
    </div>
  );
}
