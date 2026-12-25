import { markNotificationsRead, notificationHref, studentNotifications, type StudentNotification } from "@asr/core";
import { AtSign, Bell, CalendarDays, ClipboardPen, GraduationCap, LockOpen, Megaphone, MessageCircle, MessagesSquare, Reply } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { EmptyState, PageTitle, PortalCanvas } from "../_ui/ui";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Notifications", robots: { index: false } };

const ICON = { comment: MessageCircle, reply: Reply, follow: MessagesSquare, lesson_reply: GraduationCap, team_post: Megaphone, event: CalendarDays, mention: AtSign, assignment: ClipboardPen, unlock: LockOpen } as const;

function line(n: StudentNotification) {
  switch (n.kind) {
    case "comment":
      return <><b>{n.by}</b> commented on your post <b>{n.title}</b></>;
    case "reply":
      return <><b>{n.by}</b> replied to your comment on <b>{n.title}</b></>;
    case "follow":
      return (n.count ?? 1) > 1
        ? <><b>{n.by}</b> and {n.count! - 1 === 1 ? "1 other" : `${n.count! - 1} others`} commented on <b>{n.title}</b></>
        : <><b>{n.by}</b> commented on <b>{n.title}</b>, a post you follow</>;
    case "lesson_reply":
      return <><b>{n.by}</b> replied to your question on <b>{n.title}</b></>;
    case "team_post":
      return <><b>{n.by}</b> posted in {n.space}: <b>{n.title}</b></>;
    case "event":
      return <>New event in {n.space}: <b>{n.title}</b></>;
    case "mention":
      return <><b>{n.by}</b> mentioned you in <b>{n.title}</b></>;
    case "assignment":
      return n.status === "approved" ? <>Your assignment on <b>{n.title}</b> was approved</> : <>Your assignment on <b>{n.title}</b> needs changes</>;
    case "unlock":
      return <>A new module is open in {n.course}: <b>{n.title}</b></>;
  }
}

function ago(iso: string) {
  const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** Notifications: what happened around the member in the last 30 days. Opening the page marks them as seen. */
export default async function Notifications({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const { contactId, home, color } = await requirePortal(sub, "/notifications");
  const list = await portalTx((tx) => studentNotifications(tx, sub, contactId));
  if (list.unread) await portalTx((tx) => markNotificationsRead(tx, sub, contactId));
  const seen = list.seen_at ? new Date(list.seen_at).getTime() : 0;
  const base = await portalBase(sub);
  return (
    <PortalShell sub={sub} tab="community" home={{ ...home, unread_notifications: 0 }}>
      <PortalCanvas width="max-w-2xl" className="space-y-4">
        <PageTitle title="Notifications" />
        {list.items.length === 0 ? (
          <EmptyState icon={Bell} title="You're all caught up" color={color}>
            Replies to your posts and questions, team posts, new events and assignment reviews show here.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-black/[0.06] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
            {list.items.map((n) => {
              const Icon = ICON[n.kind];
              const fresh = new Date(n.created_at).getTime() > seen;
              return (
                <li key={`${n.kind}:${n.id}`}>
                  <Link href={notificationHref(base, n)} className={`flex min-h-16 gap-3 px-4 py-3.5 hover:bg-black/[0.03] ${fresh ? "bg-black/[0.02]" : ""}`}>
                    <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full" style={{ backgroundColor: `${color}14` }}><Icon className="size-[18px]" style={{ color: "var(--primary-ink)" }} aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] leading-snug text-[var(--text-soft)]">{line(n)}</span>
                      {n.text && n.kind !== "team_post" ? <span className="mt-0.5 block truncate text-sm text-[var(--text-soft)]">{n.text}</span> : null}
                      <span className="mt-0.5 block text-[13px] text-[var(--muted)]">{ago(n.created_at)}</span>
                    </span>
                    {fresh ? <span className="mt-2 size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-label="New" /> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </PortalCanvas>
    </PortalShell>
  );
}
