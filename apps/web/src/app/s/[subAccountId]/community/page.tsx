import { canManage, ensureGeneralCommunity, listCommunities } from "@asr/core";
import { Users } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, EmptyState, Field, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createCommunityAction } from "./actions";

export const metadata = { title: "Community" };

export default async function CommunityList({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "community");
  const list = await asUser(async (tx) => {
    // The main community (the portal's Community tab) is made the first time an admin opens this page.
    if (canManage(ctx.level)) await ensureGeneralCommunity(tx, { agencyId: ctx.agency.id, subAccountId });
    return listCommunities(tx, subAccountId);
  });
  const create = canManage(ctx.level) ? (
    <FormDialog trigger="New group" title="New group" description="A discussion group in your community. Starts with Announcements (team only), General and Wins channels. Each course gets its own group automatically." action={createCommunityAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. Conceive Naturally Circle" />
    </FormDialog>
  ) : null;
  return (
    <>
      <PageHeader title="Community" description="Your members' space in the student portal: the main community for everyone with access, plus groups. Each course has its own group." actions={create} />
      {list.length === 0 ? (
        <EmptyState icon={Users} title="No community yet" action={create}>Give members a place to share progress, ask questions and celebrate wins.</EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <Link key={c.id} href={`/s/${subAccountId}/community/${c.id}`}>
              <Card className="p-5 hover:border-brand/40">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-ink">{c.name}</p>
                  {c.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft</Badge>}
                </div>
                <p className="mt-1 text-xs text-muted">
                  {c.kind === "general" ? "Main community · everyone with access" : c.courseTitle ? `Group · comes with "${c.courseTitle}"` : "Group"}
                </p>
                <p className="mt-1 text-xs text-muted">{c.kind === "general" ? "" : `${c.members} members · `}{c.posts} posts</p>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
