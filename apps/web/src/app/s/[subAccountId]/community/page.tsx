import { canManage, listCommunities } from "@asr/core";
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
  const list = await asUser((tx) => listCommunities(tx, subAccountId));
  const create = canManage(ctx.level) ? (
    <FormDialog trigger="New community" title="New community" description="Starts with Announcements (team only), General and Wins channels." action={createCommunityAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. Conceive Naturally Circle" />
    </FormDialog>
  ) : null;
  return (
    <>
      <PageHeader title="Community" description="A members-only space in your student portal: posts, comments and likes." actions={create} />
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
                <p className="mt-1 text-xs text-muted">{c.members} members · {c.posts} posts</p>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
