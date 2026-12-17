import { studentChat, studentChatUnread, studentTierBadges } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { blockMemberAction, sendChatAction } from "../../actions";
import { AutoRefresh } from "../../_ui/auto-refresh";
import { ConfirmSubmit } from "../../_ui/confirm-submit";
import { requirePortal } from "../../_ui/load";
import { PortalShell } from "../../_ui/shell";
import { TierBadge } from "../../_ui/tier-badge";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { LinkedText } from "@/components/linked-text";

export const dynamic = "force-dynamic";
export const metadata = { title: "Chat", robots: { index: false } };
const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** One member chat: the messages, a box to reply, and Block / Unblock. Opening it marks it read. */
export default async function Chat({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId: sub, contactId } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub);
  const { chat, unread, tier } = await portalTx(async (tx) => {
    const chat = await studentChat(tx, sub, portal.contactId, contactId);
    const tier = chat ? ((await studentTierBadges(tx, sub, [contactId]).catch(() => null))?.[contactId] ?? null) : null;
    // Opening the chat read it, so the tab's badge is counted again afterwards.
    return { chat, unread: chat ? await studentChatUnread(tx, sub, portal.contactId) : null, tier };
  });
  if (!chat) notFound();
  const home = { ...portal.home, unread_chats: unread };
  return (
    <PortalShell sub={sub} tab="chats" home={home}>
      <AutoRefresh seconds={10} />
      <div className="mx-auto flex max-w-2xl flex-col gap-3 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <Link href={`${base}/chats`} className="-my-2 inline-flex h-11 items-center text-sm text-black/55 hover:text-black">
              ← Chats
            </Link>
            <h1 className="flex min-w-0 items-center gap-2 text-[22px] leading-tight font-bold tracking-tight">
              <span className="truncate">{chat.other.name}</span>
              <TierBadge badge={tier} />
            </h1>
          </div>
          <form action={blockMemberAction.bind(null, sub, contactId, !chat.blocked_by_me)}>
            {chat.blocked_by_me ? (
              <button className="h-10 rounded-xl px-3.5 text-sm text-black/60 ring-1 ring-black/10 hover:text-black">Unblock</button>
            ) : (
              <ConfirmSubmit message={`Block ${chat.other.name}? Neither of you will be able to message the other.`} className="h-10 rounded-xl px-3.5 text-sm text-black/60 ring-1 ring-black/10 hover:text-red-700">
                Block
              </ConfirmSubmit>
            )}
          </form>
        </div>
        <ol aria-label={`Messages with ${chat.other.name}`} className="flex min-h-48 flex-col gap-2 rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
          {!chat.messages.length ? <li className="m-auto text-sm text-black/50">Say hello to {chat.other.name}.</li> : null}
          {chat.messages.map((m) => (
            <li key={m.id} data-chat-message={m.mine ? "mine" : "theirs"} className={`flex max-w-[85%] flex-col ${m.mine ? "self-end items-end" : "self-start items-start"}`}>
              <LinkedText
                text={m.body}
                className={`rounded-2xl px-3 py-2 text-[15px] whitespace-pre-wrap break-words ${m.mine ? "text-white" : "bg-black/5 text-black"}`}
                style={m.mine ? { backgroundColor: portal.color } : undefined}
              />
              <span className="mt-0.5 text-[11px] text-black/40">{WHEN.format(new Date(m.at))}</span>
            </li>
          ))}
        </ol>
        {chat.can_send ? (
          <ActionForm action={sendChatAction.bind(null, sub, contactId)} resetOnSuccess className="flex items-end gap-2 rounded-2xl bg-white p-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
            <textarea name="body" rows={2} maxLength={2000} required placeholder={`Message ${chat.other.name}`} aria-label="Message" className="min-w-0 flex-1 resize-none rounded-xl border border-black/10 px-3 py-2 text-base outline-none focus:border-black/30" />
            <SubmitButton className="h-11">Send</SubmitButton>
          </ActionForm>
        ) : (
          <p className="rounded-2xl bg-white p-4 text-center text-sm text-black/60 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
            {chat.blocked_by_me ? `You blocked ${chat.other.name}. Unblock to message them.` : `You can't message ${chat.other.name} right now.`}
          </p>
        )}
      </div>
    </PortalShell>
  );
}
