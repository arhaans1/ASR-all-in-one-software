import { canManage, getFeedSettings, listCommunityReports, listCommunityTags, MAX_TAGS_PER_PORTAL, POST_REPORT_REASON_LABELS, TAG_COLORS, type CommunityReportRow } from "@asr/core";
import { ArrowDown, ArrowUp, Flag } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";
import { learningPortals } from "@/lib/learning-portal";
import { zoneTime } from "@/lib/zone-time";
import { createTagAction, deleteTagAction, feedSettingsAction, hideTargetAction, moveTagAction, resolveReportAction, updateTagAction } from "./actions";

export const metadata = { title: "Reports & tags" };

const STATUSES = ["open", "resolved", "dismissed", "all"] as const;
type Status = (typeof STATUSES)[number];
const COLOR_LABEL: Record<(typeof TAG_COLORS)[number], string> = { primary: "Brand", secondary: "Second colour", success: "Green", warning: "Amber", danger: "Red", link: "Link colour", muted: "Grey" };

/**
 * Reports, tags and posting rules for the community being worked on (docs/COMMUNITY.md "Reports" and "Tags"). Everyone
 * with the Community module reads; managers and staff with "Moderate the community" act (RLS decides either way).
 */
export default async function ReportsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ status?: string }> }) {
  const { subAccountId: sub } = await params;
  const sp = await searchParams;
  const status: Status = STATUSES.includes(sp.status as Status) ? (sp.status as Status) : "open";
  const ctx = await requireModule(sub, "community");
  const { portal } = await learningPortals(sub);
  const [reports, tags, settings] = await asUser(async (tx) => [
    await listCommunityReports(tx, sub, { status, portalId: portal.id, limit: 200 }),
    await listCommunityTags(tx, sub, portal.id),
    await getFeedSettings(tx, sub, portal.id),
  ] as const);
  const moderator = canManage(ctx.level) || ctx.permissions.includes("community.moderate");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const base = `/s/${sub}/learning/reports`;
  const postHref = (r: CommunityReportRow) => (r.postId && r.target.communityId ? `/s/${sub}/learning/community/${r.target.communityId}/p/${r.postId}` : null);

  return (
    <div className="space-y-6">
      <Card data-testid="reports">
        <CardHeader
          title="Reports"
          description="What members reported in this community. Only moderators see reports; members never see who reported them."
          actions={
            <nav aria-label="Report status" className="flex gap-1 text-sm">
              {STATUSES.map((s) => (
                <Link key={s} href={s === "open" ? base : `${base}?status=${s}`} aria-current={status === s ? "page" : undefined} className={cn("rounded-md px-2.5 py-1.5 capitalize", status === s ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>
                  {s}
                </Link>
              ))}
            </nav>
          }
        />
        <CardBody className="space-y-3">
          {reports.length === 0 ? (
            <EmptyState icon={Flag} title={status === "open" ? "No open reports" : "Nothing here"} className="border-0 py-8 shadow-none">
              When a member reports a post, comment or member, it shows here and in the portal&apos;s moderator queue.
            </EmptyState>
          ) : (
            reports.map((r) => (
              <article key={r.id} data-report-row={r.id} className="rounded-lg border border-line p-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone={r.status === "open" ? "danger" : r.status === "resolved" ? "success" : "neutral"}>{r.status}</Badge>
                  <span className="font-medium">{POST_REPORT_REASON_LABELS[r.reason]}</span>
                  <span className="text-muted">
                    · {r.targetType} · by {r.reporter} · {zoneTime(r.createdAt, tz)}
                  </span>
                  {r.target.hidden ? <Badge>hidden</Badge> : null}
                </div>
                {r.target.title || r.target.body ? (
                  <div className="mt-2 rounded-md bg-surface-muted/60 p-3 text-sm">
                    {r.target.author ? <p className="text-xs font-medium text-muted">{r.target.author}</p> : null}
                    {r.target.title ? <p className="font-semibold">{r.target.title}</p> : null}
                    {r.target.body ? <p className="line-clamp-4 whitespace-pre-wrap">{r.target.body}</p> : null}
                  </div>
                ) : r.targetType === "member" && r.target.author ? (
                  <p className="mt-2 text-sm">
                    Member: <span className="font-medium">{r.target.author}</span>
                  </p>
                ) : (
                  <p className="mt-2 text-sm text-muted">This was deleted.</p>
                )}
                {r.note ? <p className="mt-2 text-sm">“{r.note}”</p> : null}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {postHref(r) ? (
                    <Link href={postHref(r)!} className="text-sm text-brand underline-offset-2 hover:underline">
                      Open the post
                    </Link>
                  ) : null}
                  {moderator && r.status === "open" ? (
                    <>
                      <ActionForm action={resolveReportAction.bind(null, sub, r.id, "resolved")}>
                        <SubmitButton small>Resolve</SubmitButton>
                      </ActionForm>
                      <ActionForm action={resolveReportAction.bind(null, sub, r.id, "dismissed")}>
                        <SubmitButton small variant="secondary">
                          Dismiss
                        </SubmitButton>
                      </ActionForm>
                    </>
                  ) : null}
                  {moderator && r.targetType !== "member" && (r.postId || r.commentId) && (r.target.title || r.target.body) ? (
                    <ActionForm action={hideTargetAction.bind(null, sub, { type: r.targetType === "post" ? "post" : "comment", id: (r.targetType === "post" ? r.postId : r.commentId)! }, !r.target.hidden)}>
                      <SubmitButton small variant="secondary">
                        {r.target.hidden ? "Unhide" : "Hide from members"}
                      </SubmitButton>
                    </ActionForm>
                  ) : null}
                </div>
              </article>
            ))
          )}
        </CardBody>
      </Card>

      <Card data-testid="tags">
        <CardHeader title="Tags" description={`Members pick up to 3 on a post, and filter the feed by them. Up to ${MAX_TAGS_PER_PORTAL} in this community; colours follow its Design.`} />
        <CardBody className="space-y-3">
          {tags.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {tags.map((t, i) => (
                <li key={t.id} data-tag-row={t.slug} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  {moderator ? (
                    <>
                      <ActionForm action={updateTagAction.bind(null, sub, t.id)} className="flex flex-1 flex-wrap items-center gap-2">
                        <Input name="name" defaultValue={t.name} maxLength={30} aria-label="Tag name" className="w-48" />
                        <Select name="color" defaultValue={t.color} aria-label="Colour" className="w-36">
                          {TAG_COLORS.map((c) => (
                            <option key={c} value={c}>
                              {COLOR_LABEL[c]}
                            </option>
                          ))}
                        </Select>
                        <SubmitButton small variant="secondary">
                          Save
                        </SubmitButton>
                        <span className="text-xs text-muted">
                          #{t.slug} · {t.posts} {t.posts === 1 ? "post" : "posts"}
                        </span>
                      </ActionForm>
                      <div className="flex items-center gap-1">
                        {i > 0 ? (
                          <ActionForm action={moveTagAction.bind(null, sub, swap(tags.map((x) => x.id), i, i - 1))}>
                            <button aria-label={`Move ${t.name} up`} className="rounded p-1.5 text-muted hover:text-ink">
                              <ArrowUp className="size-4" />
                            </button>
                          </ActionForm>
                        ) : null}
                        {i < tags.length - 1 ? (
                          <ActionForm action={moveTagAction.bind(null, sub, swap(tags.map((x) => x.id), i, i + 1))}>
                            <button aria-label={`Move ${t.name} down`} className="rounded p-1.5 text-muted hover:text-ink">
                              <ArrowDown className="size-4" />
                            </button>
                          </ActionForm>
                        ) : null}
                        <ActionForm action={deleteTagAction.bind(null, sub, t.id)}>
                          <SubmitButton small variant="danger" confirm={`Delete #${t.name}? It comes off ${t.posts} ${t.posts === 1 ? "post" : "posts"}.`}>
                            Delete
                          </SubmitButton>
                        </ActionForm>
                      </div>
                    </>
                  ) : (
                    <span className="text-sm">
                      #{t.name} <span className="text-muted">· {t.posts}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No tags yet. Add a few topics members can sort their posts by, like &ldquo;Wins&rdquo; or &ldquo;Questions&rdquo;.</p>
          )}
          {moderator && tags.length < MAX_TAGS_PER_PORTAL ? (
            <ActionForm action={createTagAction.bind(null, sub)} resetOnSuccess className="flex flex-wrap items-center gap-2">
              <Input name="name" required maxLength={30} placeholder="New tag, e.g. Wins" aria-label="New tag" className="w-56" />
              <Select name="color" defaultValue="primary" aria-label="Colour" className="w-36">
                {TAG_COLORS.map((c) => (
                  <option key={c} value={c}>
                    {COLOR_LABEL[c]}
                  </option>
                ))}
              </Select>
              <SubmitButton small>Add tag</SubmitButton>
            </ActionForm>
          ) : null}
        </CardBody>
      </Card>

      <Card data-testid="posting-rules">
        <CardHeader title="Posting rules" description="For everyone posting in this community's feed and groups." />
        <CardBody>
          <ActionForm action={feedSettingsAction.bind(null, sub)} className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" name="memberPolls" defaultChecked={settings.memberPolls} disabled={!moderator} className="mt-0.5" />
              <span>
                <span className="font-medium">Members can add polls</span>
                <span className="block text-muted">2 to 6 answers, optionally several answers each and a closing time. Off: only the team posts polls.</span>
              </span>
            </label>
            <label className="block text-sm">
              <span className="font-medium">Blocked words</span>
              <span className="block text-muted">A member&apos;s post with any of these waits for a moderator instead of going live. One per line or separated by commas.</span>
              <Textarea name="blockedWords" defaultValue={settings.blockedWords.join("\n")} disabled={!moderator} rows={4} className="mt-1.5 max-w-lg" />
            </label>
            {moderator ? <SubmitButton small>Save posting rules</SubmitButton> : null}
          </ActionForm>
        </CardBody>
      </Card>
    </div>
  );
}

function swap(ids: string[], a: number, b: number) {
  const out = [...ids];
  [out[a], out[b]] = [out[b]!, out[a]!];
  return out;
}
