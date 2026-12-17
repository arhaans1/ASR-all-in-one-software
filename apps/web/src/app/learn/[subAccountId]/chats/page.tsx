import { portalWords, studentChats, studentTierBadges, type TierBadge as TierBadgeData } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { AutoRefresh } from "../_ui/auto-refresh";
import { Avatar } from "../_ui/level";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { TierBadge } from "../_ui/tier-badge";
import { card, EmptyState, PageTitle } from "../_ui/ui";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Chats", robots: { index: false } };
const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Chats tab (member chat): the member's conversations, newest first. */
export default async function Chats({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/chats");
  const [data, tiers] = await portalTx(async (tx) => {
    const d = await studentChats(tx, sub, portal.contactId);
    const ids = d?.chats.map((c) => c.contact_id) ?? [];
    const t = ids.length ? await studentTierBadges(tx, sub, ids).catch(() => ({}) as Record<string, TierBadgeData>) : ({} as Record<string, TierBadgeData>);
    return [d, t] as const;
  });
  const words = portalWords(portal.home.branding);
  if (!data?.enabled) notFound();
  return (
    <PortalShell sub={sub} tab="chats" home={portal.home}>
      <AutoRefresh seconds={20} />
      <div className="mx-auto max-w-2xl space-y-4 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <PageTitle title="Chats">
          <Link href={`${base}/members`} className="inline-flex h-11 items-center self-start text-sm font-semibold hover:underline sm:h-auto" style={{ color: portal.color }}>
            Message a {words.member}
          </Link>
        </PageTitle>
        {!data.chats.length ? (
          <EmptyState icon={MessageCircle} title="No conversations yet" color={portal.color}>
            Open {words.Members} and press Message to start one.
          </EmptyState>
        ) : (
          <ul className={`divide-y divide-black/5 overflow-hidden ${card}`}>
            {data.chats.map((c) => (
              <li key={c.id} data-chat={c.name}>
                <Link href={`${base}/chats/${c.contact_id}`} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-black/[0.02]">
                  <Avatar name={c.name} color={portal.color} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className={`truncate ${c.unread ? "font-bold" : "font-semibold"}`}>{c.name}</span>
                        <TierBadge badge={tiers[c.contact_id]} />
                      </span>
                      <span className="shrink-0 text-xs text-black/45">{WHEN.format(new Date(c.last_at))}</span>
                    </p>
                    <p className={`truncate text-sm ${c.unread ? "font-medium text-black" : "text-black/55"}`}>
                      {c.last_from_me ? "You: " : ""}
                      {c.last_body ?? ""}
                    </p>
                  </div>
                  {c.unread ? (
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white" style={{ backgroundColor: portal.color }} aria-label={`${c.unread} unread`}>
                      {c.unread}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="text-center text-xs text-black/45">Chats are private between you and the other {words.member}.</p>
      </div>
    </PortalShell>
  );
}
