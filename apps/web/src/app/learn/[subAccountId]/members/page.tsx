import { portalWords, safeHref, studentMembers } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { Search } from "lucide-react";
import { requirePortal } from "../_ui/load";
import { Avatar } from "../_ui/level";
import { RoleBadge } from "../_ui/role-badge";
import { PortalShell } from "../_ui/shell";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Members", robots: { index: false } };
const MONTH = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, month: "short", year: "numeric" });

/** Members tab: everyone in the community (the team too, with its badge: docs/COMMUNITY.md "Members tab"), most active first, with their level and bio. */
export default async function Members({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/members");
  const q = typeof (await searchParams).q === "string" ? (await searchParams).q!.trim().slice(0, 60) : "";
  const dir = await portalTx((tx) => studentMembers(tx, sub, portal.contactId, q || null));
  // Member chat is on: each member gets a Message button.
  const chatOn = portal.home.unread_chats != null;
  const words = portalWords(portal.home.branding);
  return (
    <PortalShell sub={sub} tab="members" home={portal.home}>
      <div className="mx-auto max-w-5xl space-y-4 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="text-xl font-bold">
            {words.Members} <span className="text-base font-normal text-black/50">{dir?.total ?? 0}</span>
          </h1>
          <form className="relative w-full sm:w-64" role="search">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-black/40" aria-hidden="true" />
            <input name="q" defaultValue={q} placeholder={`Search ${words.members}`} aria-label={`Search ${words.members}`} className="w-full rounded-xl border border-black/10 bg-white py-2 pr-3 pl-9 text-base outline-none" />
          </form>
        </div>
        {!dir?.members.length ? <p className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">{q ? `No ${words.members} match that name.` : `No ${words.members} yet.`}</p> : null}
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {dir?.members.map((m) => {
            const link = m.link ? safeHref(m.link) : null;
            return (
              <li key={m.contact_id} data-member={m.contact_id} data-team={m.team ? "true" : undefined} className="flex gap-3 rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
                <Avatar name={m.name} level={m.level} color={portal.color} />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-1.5 font-semibold">
                    <span className="truncate">{m.name}</span>
                    {m.team ? <RoleBadge role="team" color={portal.color} teamLabel={words.TeamBadge} /> : null}
                    {m.me ? <span className="shrink-0 text-xs font-normal text-black/45">(you)</span> : null}
                  </p>
                  <p className="text-xs text-black/50">
                    Level {m.level} · {m.points} {m.points === 1 ? "point" : "points"}
                    {m.joined_at ? ` · joined ${MONTH.format(new Date(m.joined_at))}` : ""}
                  </p>
                  {m.bio ? <p className="mt-1.5 line-clamp-3 text-sm whitespace-pre-wrap text-black/75">{m.bio}</p> : null}
                  {chatOn && !m.me ? (
                    <Link href={`${base}/chats/${m.contact_id}`} className="mt-1.5 inline-block rounded-lg px-2.5 py-1 text-xs font-semibold ring-1 ring-black/10 hover:bg-black/[0.03]" style={{ color: portal.color }}>
                      Message
                    </Link>
                  ) : null}
                  {link ? (
                    <a href={link} target="_blank" rel="noopener noreferrer nofollow ugc" className="mt-1 block truncate text-sm hover:underline" style={{ color: portal.color }}>
                      {link.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                    </a>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </PortalShell>
  );
}
