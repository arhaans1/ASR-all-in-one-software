import { getSocialSettings, listSocialAccounts, listSocialFeedItems, listSocialFeeds, SOCIAL_FEED_ACTIONS } from "@asr/core";
import { ArrowLeft, Rss } from "lucide-react";
import Link from "next/link";
import { Badge, ButtonLink, Card, CardBody, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { canScheduleSocial } from "../permissions";
import { FeedButtons, FeedForm } from "./feed-form";

export const metadata = { title: "RSS feeds" };

const ITEM_STATUS = { seen: { label: "Already there", tone: "neutral" }, posted: { label: "Post made", tone: "success" }, skipped: { label: "Skipped", tone: "warning" } } as const;

export default async function SocialFeedsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "social");
  const perms = ctx.level === "platform_admin" ? null : ctx.permissions;
  const canEdit = !perms || perms.includes("social.create");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const fmt = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: tz });
  const { accounts, feeds, settings, items } = await asUser(async (tx) => {
    const feeds = await listSocialFeeds(tx, subAccountId);
    return {
      accounts: await listSocialAccounts(tx, subAccountId),
      settings: await getSocialSettings(tx, subAccountId),
      feeds,
      items: new Map(await Promise.all(feeds.map(async (f) => [f.id, await listSocialFeedItems(tx, subAccountId, f.id, 10)] as const))),
    };
  });
  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name, platform: a.platform }));
  const names = new Map(accounts.map((a) => [a.id, `${a.name} (${a.platform === "facebook" ? "Facebook" : "Instagram"})`]));
  const base = `/s/${subAccountId}/social`;
  const canSchedule = canScheduleSocial(perms, false);
  return (
    <div className="space-y-4">
      <PageHeader
        title="RSS feeds"
        description="Turn new items from a blog, YouTube channel or news feed into posts. Feeds are read about once an hour."
        actions={
          <ButtonLink href={base} variant="secondary" size="sm">
            <ArrowLeft /> Planner
          </ButtonLink>
        }
      />
      {canEdit ? (
        <Card>
          <CardBody>
            <h2 className="mb-3 font-semibold text-ink">Add a feed</h2>
            <FeedForm subAccountId={subAccountId} accounts={accountOptions} canSchedule={canSchedule} requireApproval={settings.requireApproval} timezone={tz} />
          </CardBody>
        </Card>
      ) : null}
      {feeds.length === 0 ? (
        <EmptyState icon={Rss} title="No feeds yet">
          Add your blog&apos;s or YouTube channel&apos;s feed address. Items already in it are only remembered; new ones become posts.
        </EmptyState>
      ) : (
        feeds.map((f) => {
          const list = items.get(f.id) ?? [];
          return (
            <Card key={f.id} data-feed={f.id}>
              <CardBody className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                      <Rss className="size-4 text-muted" aria-hidden /> {f.name}
                      {f.active ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
                    </h2>
                    <p className="break-all text-sm text-muted">{f.url}</p>
                    <p className="mt-1 text-sm">
                      {SOCIAL_FEED_ACTIONS[f.action]}
                      {f.action !== "draft" ? (f.postAt ? `, one a day at ${f.postAt}` : ", as soon as found") : ""}
                      {f.accountIds.length ? ` · ${f.accountIds.map((id) => names.get(id) ?? "a removed account").join(", ")}` : " · no accounts yet"}
                    </p>
                    <p className="text-xs text-muted">
                      {f.checkedAt ? `Last read ${fmt.format(f.checkedAt)}` : "Not read yet"} · {f.postsMade} {f.postsMade === 1 ? "post" : "posts"} made
                    </p>
                    {f.lastError ? (
                      <p className="mt-1 text-sm text-danger" role="status">
                        Couldn&apos;t read it last time: {f.lastError}
                      </p>
                    ) : null}
                  </div>
                  {canEdit ? <FeedButtons subAccountId={subAccountId} feedId={f.id} active={f.active} /> : null}
                </div>
                {canEdit ? (
                  <details>
                    <summary className="cursor-pointer text-sm font-medium text-brand">Change</summary>
                    <div className="mt-3">
                      <FeedForm subAccountId={subAccountId} accounts={accountOptions} canSchedule={canSchedule} requireApproval={settings.requireApproval} timezone={tz} feed={f} />
                    </div>
                  </details>
                ) : null}
                {list.length ? (
                  <div>
                    <h3 className="text-sm font-medium text-ink">Latest items</h3>
                    <ul className="mt-1 divide-y divide-line text-sm">
                      {list.map((i) => (
                        <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                          <span className="min-w-0">
                            {i.link ? (
                              <a href={i.link} target="_blank" rel="noreferrer" className="hover:underline">
                                {i.title || i.link}
                              </a>
                            ) : (
                              i.title || "(no title)"
                            )}
                            {i.note ? <span className="block text-xs text-muted">{i.note}</span> : null}
                          </span>
                          <span className="flex items-center gap-2">
                            <Badge tone={ITEM_STATUS[i.status].tone}>{ITEM_STATUS[i.status].label}</Badge>
                            {i.postId ? (
                              <Link href={`${base}/${i.postId}`} className="text-brand hover:underline">
                                Open post
                              </Link>
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </CardBody>
            </Card>
          );
        })
      )}
    </div>
  );
}
