import { redirect } from "next/navigation";

/** /learning/engagement/moderation: the Engagement tab's moderation queue. */
export default async function ModerationRedirect({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  redirect(`/s/${subAccountId}/learning/engagement?tab=moderation`);
}
