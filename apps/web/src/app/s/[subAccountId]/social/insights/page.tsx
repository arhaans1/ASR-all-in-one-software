import { pickedDates, SOCIAL_PLATFORM_LABELS, socialInsightsOverview } from "@asr/core";
import { ExternalLink } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { reportDates, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";
import { fmtCount } from "../insights-view";
import { canCreateSocial } from "../permissions";
import { SocialHeader } from "../social-header";

export const metadata = { title: "Social insights" };

/** A simple overview: follower counts per account, and the numbers of posts published from the planner. */
export default async function SocialInsightsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "social");
  const dates = await reportDates(subAccountId, await searchParams);
  const data = await asUser((tx) => socialInsightsOverview(tx, subAccountId, dates));
  const base = `/s/${subAccountId}/social`;
  const fmt = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: ctx.subAccount.timezone });
  const totals = {
    followers: data.accounts.reduce((s, a) => s + (a.followers ?? 0), 0),
    posts: data.posts.length,
    reach: data.posts.reduce((s, p) => s + (p.insights?.reach ?? 0), 0),
    engagement: data.posts.reduce((s, p) => s + (p.insights?.engagement ?? 0), 0),
  };
  return (
    <div className="space-y-4">
      <SocialHeader subAccountId={subAccountId} active="insights" canCreate={canCreateSocial(ctx)}>
        Followers, reach and engagement for posts published from the planner. Numbers come from Meta and refresh on their own.
      </SocialHeader>
      <DateRangePicker value={pickedDates(dates)} />
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: "Followers (all accounts)", value: totals.followers },
          { label: "Posts published", value: totals.posts },
          { label: "Reach", value: totals.reach },
          { label: "Engagement", value: totals.engagement },
        ].map((t) => (
          <div key={t.label} className="rounded-xl border border-line bg-surface p-4 shadow-xs">
            <dt className="text-xs text-muted">{t.label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums text-ink">{fmtCount(t.value)}</dd>
          </div>
        ))}
      </dl>
      <Card>
        <CardHeader title="Accounts" description="Follower counts refresh every few hours." />
        <CardBody>
          {data.accounts.length ? (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Account</th>
                    <th className={`${table.th} text-right`}>Followers</th>
                    <th className={`${table.th} text-right`}>Posts</th>
                    <th className={`${table.th} text-right`}>Reach</th>
                    <th className={`${table.th} text-right`}>Engagement</th>
                  </tr>
                </thead>
                <tbody>
                  {data.accounts.map((a) => (
                    <tr key={a.id} className={table.row}>
                      <td className={table.td}>
                        <span className="font-medium text-ink">{a.name}</span> <span className="text-xs text-muted">{SOCIAL_PLATFORM_LABELS[a.platform]}</span>
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(a.followers)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(a.posts)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(a.reach)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(a.engagement)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">
              No accounts connected. <Link className="text-brand hover:underline" href={`${base}/accounts`}>Connect one</Link>.
            </p>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Posts" description={`Published in these dates: ${dates.label}.`} />
        <CardBody>
          {data.posts.length ? (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Post</th>
                    <th className={table.th}>Account</th>
                    <th className={`${table.th} text-right`}>Reach</th>
                    <th className={`${table.th} text-right`}>Impressions</th>
                    <th className={`${table.th} text-right`}>Engagement</th>
                  </tr>
                </thead>
                <tbody>
                  {data.posts.map((p) => (
                    <tr data-click-row="" key={p.targetId} className={table.row}>
                      <td className={`${table.td} max-w-xs`}>
                        <RowLink href={`${base}/${p.postId}`} className="line-clamp-2 text-ink hover:underline">
                          {p.body.trim() || "(no text)"}
                        </RowLink>
                        <span className="text-xs text-muted">
                          {p.postedAt ? fmt.format(new Date(p.postedAt)) : ""}
                          {p.permalink ? (
                            <>
                              {" · "}
                              <a href={p.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-brand hover:underline">
                                View <ExternalLink className="size-3" />
                              </a>
                            </>
                          ) : null}
                        </span>
                      </td>
                      <td className={table.td}>
                        {p.accountName} <span className="text-xs text-muted">{SOCIAL_PLATFORM_LABELS[p.platform]}</span>
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(p.insights?.reach)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(p.insights?.impressions)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmtCount(p.insights?.engagement)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">No posts published in this period.</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
