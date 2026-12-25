import { canManage, ensureGeneralCommunity, listCommunities, recentCommunityActivity, recentNewOwners } from "@asr/core";
import { BookOpen, Globe, Hash, MessageSquare, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardHeader, EmptyState, Field } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { plural } from "@/lib/plural";
import { asPortalUser, learningPortals } from "@/lib/learning-portal";
import { requireModule, startLoading } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { createCommunityAction, moderateAction } from "./actions";
import { NewOwnerPrompt } from "./new-owner-prompt";


export const metadata = { title: "Community · Courses & Community" };

export default async function CommunityList({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Recent activity loads while the access check runs (RLS applies), next to the list below.
  const ctx = await requireModule(subAccountId, "community");
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM"): its main community, groups and activity.
  const { portal } = await learningPortals(subAccountId);
  const recent = startLoading(asPortalUser(portal.id, (tx) => recentCommunityActivity(tx, subAccountId, 15)));
  const manager = canManage(ctx.level);
  const moderator = manager || ctx.permissions.includes("community.moderate");
  const [loaded, activity] = await Promise.all([
    asPortalUser(portal.id, async (tx) => {
      // The main community (the portal's Community tab) is made the first time an admin opens this page.
      if (manager) await ensureGeneralCommunity(tx, { agencyId: ctx.agency.id, subAccountId, portalId: portal.id });
      const communities = await listCommunities(tx, subAccountId);
      // A new owner in the last 30 days: offer to move the team's posts to them (docs/COMMUNITY.md "Post as and changing authors").
      const newOwners = manager ? await recentNewOwners(tx, subAccountId).catch(() => []) : [];
      return { communities, newOwners };
    }),
    recent(),
  ]);
  const list = loaded.communities;
  const main = list.find((c) => c.kind === "general") ?? list[0];
  const create = manager ? (
    <FormDialog trigger="New group" title="New group" description="A discussion group in your community. Starts with Announcements (team only), General and Wins channels. Each course gets its own group automatically." action={createCommunityAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. Conceive Naturally Circle" />
    </FormDialog>
  ) : null;
  return (
    <>
      {/* The Community tab (docs/COURSES.md "Courses & Community area"): the main community and groups. */}
      {main && loaded.newOwners.length ? <NewOwnerPrompt owners={loaded.newOwners.map((o) => ({ key: o.membershipId, userId: o.userId, name: o.name }))} settingsHref={`/s/${subAccountId}/learning/community/${main.id}?tab=settings`} /> : null}
      {create && list.length ? <div className="mb-4 flex justify-end">{create}</div> : null}
      {list.length === 0 ? (
        <EmptyState icon={Users} title="No community yet" action={create}>Give members a place to share progress, ask questions and celebrate wins.</EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => {
            const Icon = c.kind === "general" ? Globe : c.courseTitle ? BookOpen : Hash;
            return (
              <Link key={c.id} href={`/s/${subAccountId}/learning/community/${c.id}`} className="group">
                <Card className="flex h-full flex-col p-5 transition hover:border-brand/40 hover:shadow-sm">
                  <div className="flex items-start gap-3">
                    <span className={cn("grid size-10 shrink-0 place-items-center rounded-lg", c.kind === "general" ? "bg-brand text-on-brand" : "bg-brand/10 text-brand")}>
                      <Icon className="size-5" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate font-medium text-ink group-hover:text-brand">{c.name}</p>
                        {c.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft</Badge>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted">
                        {c.kind === "general" ? `${portal.first ? "Main community" : portal.name} · everyone with access` : c.courseTitle ? `Group · comes with "${c.courseTitle}"` : "Group"}
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 flex items-center gap-4 border-t border-line pt-3 text-xs text-muted">
                    {c.kind === "general" ? null : (
                      <span
                        className="inline-flex items-center gap-1.5"
                        title={c.team ? `The portal shows ${plural(c.members + c.team, "member")}: your team can open it too.` : undefined}
                      >
                        <Users className="size-3.5" aria-hidden />{plural(c.members, "member")}{c.team ? ` · ${c.team} team` : ""}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5"><MessageSquare className="size-3.5" aria-hidden />{plural(c.posts, "post")}</span>
                  </div>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
      {activity.length ? (
        <Card className="mt-8">
          <CardHeader title="Recent activity" description="The latest posts and comments in every space. Open one to reply, or delete anything that doesn't belong." />
          <ul className="divide-y divide-line">
            {activity.map((a) => (
              <li data-click-row="" key={`${a.kind}-${a.id}`} className="flex items-start gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted">
                    <span className="font-medium text-ink">{a.author}</span>
                    {a.team ? <Badge tone="brand" className="mx-1">Team</Badge> : null}
                    {a.kind === "post" ? " posted" : " commented"} in {a.community} · {zoneTime(a.createdAt, ctx.subAccount.timezone, SHORT_TIME)}
                  </p>
                  <RowLink href={`/s/${subAccountId}/learning/community/${a.communityId}/p/${a.postId}`} className="mt-0.5 line-clamp-2 block text-sm text-ink hover:underline">
                    {a.title ? <span className="font-medium">{a.title}: </span> : null}
                    {a.body}
                  </RowLink>
                </div>
                {moderator ? (
                  <ActionForm action={moderateAction.bind(null, subAccountId, a.kind, a.id)}>
                    <SubmitButton
                      variant="ghost"
                      size="sm"
                      className="text-danger"
                      confirm={a.kind === "post" ? "Delete this post with its comments? It can't be undone." : "Delete this comment? It can't be undone."}
                    >
                      Delete
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
