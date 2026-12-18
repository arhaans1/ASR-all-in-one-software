import { studentInbox, studentNewChatPerson } from "@asr/core";
import { redirect } from "next/navigation";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { requirePortal } from "../../_ui/load";
import { NewMessage } from "../../_ui/messages/new";

export const dynamic = "force-dynamic";

/**
 * A new conversation (docs/COMMUNITY.md "Messages"): pick a member or start a group. With ?to=<member>, the first
 * message to them, or their conversation when there already is one.
 */
export default async function NewThread({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ to?: string }> }) {
  const { subAccountId: sub } = await params;
  const { to } = await searchParams;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/messages/new");
  const { person, inbox } = await portalTx(async (tx) => ({
    person: to ? await studentNewChatPerson(tx, sub, portal.contactId, to) : null,
    inbox: await studentInbox(tx, sub, portal.contactId),
  }));
  if (person?.thread_id) redirect(`${base}/messages/${person.thread_id}`);
  return <NewMessage sub={sub} base={base} to={person} canCreateGroup={!!inbox?.can_create_group} groupMode={inbox?.group_mode ?? "everyone"} preview={portal.preview} />;
}
