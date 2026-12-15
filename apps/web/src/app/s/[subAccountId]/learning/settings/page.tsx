import { ensureGeneralCommunity, LEVEL_POINTS, listCommunities, POINTS_FOR } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { requireLearning } from "../access";
import { memberChatAction, postApprovalAction } from "../community/actions";

export const metadata = { title: "Settings · Courses & Community" };

/**
 * The area's Settings tab (docs/COURSES.md "Courses & Community area"): member chat, which spaces check members' posts
 * first, and how points and levels work. Account admins with Community.
 */
export default async function LearningSettingsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireLearning(subAccountId);
  if (!ctx.manager || !ctx.community) notFound();
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM").
  const list = await asPortalUser(ctx.portal.id, async (tx) => {
    await ensureGeneralCommunity(tx, { agencyId: ctx.agency.id, subAccountId, portalId: ctx.portal.id });
    return listCommunities(tx, subAccountId);
  });
  const main = list.find((c) => c.kind === "general");
  return (
    <div className="grid max-w-3xl gap-6">
      {main ? (
        <Card id="member-chat">
          <CardHeader title="Member chat" description="Private messages between members in the portal." />
          <CardBody>
            <ActionForm action={memberChatAction.bind(null, subAccountId, main.id)} className="space-y-3">
              <label className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" name="memberChat" defaultChecked={main.memberChat} className="mt-0.5 accent-brand" />
                <span>Let members message each other<span className="block text-xs text-muted">Members get a Chats tab and a Message button on the Members page. Chats are private between the two members: your team doesn&apos;t see them. Members can block someone, and get an email when a new message waits.</span></span>
              </label>
              <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      ) : null}
      <Card>
        <CardHeader title="Post approval" description="Spaces where members' new posts wait under “Waiting for approval” until an admin or moderator approves them. Comments and your team's posts aren't checked." />
        <ul className="divide-y divide-line" data-testid="post-approval-list">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <Link href={`/s/${subAccountId}/learning/community/${c.id}?tab=settings`} className="font-medium text-ink hover:text-brand hover:underline">{c.name}</Link>
                <p className="text-xs text-muted">{c.kind === "general" ? "Main community" : c.courseTitle ? `Group of "${c.courseTitle}"` : "Group"}{c.status === "published" ? "" : " · draft"}</p>
              </div>
              <ActionForm action={postApprovalAction.bind(null, subAccountId, c.id)} className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-sm text-ink">
                  <input type="checkbox" name="postApproval" defaultChecked={c.postApproval} className="accent-brand" aria-label={`Check posts first in ${c.name}`} />
                  Check posts first
                </label>
                <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
              </ActionForm>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Points and levels" description="Members earn points in the portal and move up levels; levels can unlock courses (a course's Settings → “Unlocks at level”)." />
        <CardBody className="space-y-3 text-sm">
          <p className="text-muted">
            {POINTS_FOR.post} points for a post, {POINTS_FOR.comment} for a comment, {POINTS_FOR.likeReceived} for each like they get and {POINTS_FOR.lesson} for each lesson they finish. The team&apos;s own activity isn&apos;t counted.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {LEVEL_POINTS.map((p, i) => <Badge key={p}>Level {i + 1}: {p.toLocaleString("en-IN")}+</Badge>)}
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
