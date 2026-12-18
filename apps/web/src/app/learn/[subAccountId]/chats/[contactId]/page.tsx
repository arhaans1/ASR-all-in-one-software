import { studentDmThread } from "@asr/core";
import { redirect } from "next/navigation";
import { portalTx, portalViewer } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/**
 * An old chat link (/chats/<member>, the Members tab's Message button and older emails): the conversation with that
 * member in Messages, or a new one to them (docs/COMMUNITY.md "Messages").
 */
export default async function Chat({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId: sub, contactId } = await params;
  const base = await portalBase(sub);
  const viewer = await portalViewer(sub);
  if (!viewer) redirect(`${base}/messages`);
  const thread = await portalTx((tx) => studentDmThread(tx, sub, viewer.contactId, contactId)).catch(() => null);
  redirect(thread ? `${base}/messages/${thread}` : `${base}/messages/new?to=${encodeURIComponent(contactId)}`);
}
