import { MessageCircle } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalBase } from "@/lib/portal-base";
import { primaryBtn } from "../_ui/messages/bits";

export const dynamic = "force-dynamic";

/** Messages with no conversation open: on desktop, a hint beside the list (phones show only the list). */
export default async function Messages({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  return (
    <div className="hidden h-full flex-col items-center justify-center rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-8 text-center lg:flex">
      <span className="flex size-14 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
        <MessageCircle className="size-7 text-[var(--primary-ink)]" aria-hidden="true" />
      </span>
      <p className="mt-4 font-semibold">Your messages</p>
      <p className="mt-1 max-w-xs text-sm text-[var(--muted)]">Pick a conversation, or start a new one with someone in the community.</p>
      <Link href={`${base}/messages/new`} scroll={false} className={`${primaryBtn} mt-5`}>
        New message
      </Link>
    </div>
  );
}
