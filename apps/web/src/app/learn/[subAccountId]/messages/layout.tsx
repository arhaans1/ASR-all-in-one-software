import { studentInbox, studentTierBadges, type TierBadge } from "@asr/core";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { requirePortal } from "../_ui/load";
import { MessagesFrame } from "../_ui/messages/frame";
import { PortalShell } from "../_ui/shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Messages", robots: { index: false } };

/**
 * Messages (docs/COMMUNITY.md "Messages"): the conversation list stays in place while conversations open beside it
 * (desktop) or over it (phones). The list is the member's own, read after the signed session (app.student_message_inbox).
 */
export default async function MessagesLayout({ params, children }: { params: Promise<{ subAccountId: string }>; children: ReactNode }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/messages");
  const { inbox, tiers } = await portalTx(async (tx) => {
    const inbox = await studentInbox(tx, sub, portal.contactId);
    const ids = inbox?.threads.map((t) => t.contact_id).filter((x): x is string => !!x) ?? [];
    const tiers = ids.length ? await studentTierBadges(tx, sub, ids).catch(() => ({}) as Record<string, TierBadge>) : ({} as Record<string, TierBadge>);
    return { inbox, tiers };
  });
  if (!inbox?.enabled) notFound();
  return (
    <PortalShell sub={sub} tab="chats" home={portal.home} wide>
      <MessagesFrame sub={sub} base={base} initial={inbox} tiers={tiers}>
        {children}
      </MessagesFrame>
    </PortalShell>
  );
}
