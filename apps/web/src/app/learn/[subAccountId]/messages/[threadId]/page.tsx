import { studentThread, studentTierBadges, type TierBadge } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { requirePortal } from "../../_ui/load";
import { ThreadView } from "../../_ui/messages/thread";

export const dynamic = "force-dynamic";

/** One conversation (docs/COMMUNITY.md "Messages"); only for its members (app.student_message_thread checks). */
export default async function MessageThread({ params }: { params: Promise<{ subAccountId: string; threadId: string }> }) {
  const { subAccountId: sub, threadId } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, `/messages/${threadId}`);
  const data = await portalTx(async (tx) => {
    const thread = await studentThread(tx, sub, portal.contactId, threadId);
    if (!thread) return null;
    const tiers = await studentTierBadges(
      tx,
      sub,
      thread.members.map((m) => m.contact_id),
    ).catch(() => ({}) as Record<string, TierBadge>);
    return { thread, tiers };
  });
  if (!data)
    return (
      <div data-thread-missing className="flex min-h-[50dvh] flex-col items-center justify-center gap-3 p-8 text-center lg:h-full lg:rounded-[var(--radius-card,16px)] lg:border lg:border-[var(--border)] lg:bg-[var(--surface)]">
        <p className="font-semibold">This conversation isn&apos;t available.</p>
        <p className="max-w-xs text-sm text-[var(--muted)]">It may have been a group you left, or the link is for someone else.</p>
        <Link href={`${base}/messages`} className="inline-flex h-11 items-center text-sm font-medium text-[var(--link)] hover:underline">
          Back to Messages
        </Link>
      </div>
    );
  return <ThreadView key={data.thread.id} sub={sub} base={base} initial={data.thread} tiers={data.tiers} preview={portal.preview} />;
}
