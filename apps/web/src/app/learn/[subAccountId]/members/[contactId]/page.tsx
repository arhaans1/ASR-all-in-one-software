import { portalWords, safeHref, studentMember } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { ChevronLeft, Link2, MessageCircle, Pencil, Trophy } from "lucide-react";
import { notFound } from "next/navigation";
import { requirePortal } from "../../_ui/load";
import { MemberAvatar, MemberMeta, RolePill } from "../../_ui/member-card";
import { PortalShell } from "../../_ui/shell";
import { card } from "../../_ui/ui";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Member", robots: { index: false } };

/**
 * A member's profile (docs/COMMUNITY.md "Members tab"): large avatar, name and role, @handle, bio, when they were last
 * active, joined date, location, their link, level, and Message (or Edit profile on your own).
 */
export default async function MemberProfile({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId: sub, contactId: id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, `/members/${id}`);
  const m = await portalTx((tx) => studentMember(tx, sub, portal.contactId, id));
  if (!m) notFound();
  const words = portalWords(portal.home.branding);
  const chatOn = portal.home.unread_chats != null;
  const link = m.link ? safeHref(m.link) : null;
  const color = portal.color;
  const staff = m.team || m.role === "owner" || m.role === "admin";
  return (
    <PortalShell sub={sub} tab="members" home={portal.home}>
      <div className="mx-auto max-w-2xl space-y-3 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <Link href={`${base}/members`} className="-ml-2 inline-flex h-11 items-center gap-1 rounded-xl px-2 text-sm font-medium text-black/60 hover:text-black">
          <ChevronLeft className="size-4" aria-hidden="true" /> {words.Members}
        </Link>
        <article data-member-profile={m.contact_id} className={`${card} overflow-hidden`}>
          <div className="h-20 sm:h-24" style={{ background: `linear-gradient(135deg, ${color}, ${color}88)` }} aria-hidden="true" />
          <div className="px-5 pb-5 sm:px-6 sm:pb-6">
            <div className="-mt-10 flex items-end justify-between gap-3">
              <span className="rounded-full bg-white p-1">
                <MemberAvatar m={m} color={color} size="lg" />
              </span>
              {m.me ? (
                <Link href={`${base}/account`} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-sm font-semibold ring-1 ring-black/15 hover:bg-black/[0.03]">
                  <Pencil className="size-4" aria-hidden="true" /> Edit profile
                </Link>
              ) : chatOn ? (
                <Link href={`${base}/chats/${m.contact_id}`} className="inline-flex h-11 items-center gap-2 rounded-xl px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90" style={{ backgroundColor: color }}>
                  <MessageCircle className="size-4" aria-hidden="true" /> Message
                </Link>
              ) : null}
            </div>
            <h1 className="mt-3 flex flex-wrap items-center gap-2 text-xl leading-tight font-bold sm:text-2xl">
              {m.name}
              <RolePill role={m.role} color={color} teamLabel={words.TeamBadge} />
              {m.me ? <span className="text-sm font-normal text-black/45">(you)</span> : null}
            </h1>
            <p className="mt-0.5 text-sm text-black/50">@{m.handle}</p>
            {m.bio ? <p className="mt-3 text-[15px] leading-relaxed whitespace-pre-line text-black/80">{m.bio}</p> : null}
            <MemberMeta m={m} stacked />
            {link || !staff ? (
              <ul className="mt-1.5 flex flex-col gap-1.5 text-[13px] text-black/60">
                {link ? (
                  <li className="flex min-w-0 items-center gap-2">
                    <Link2 className="size-4 shrink-0 text-black/45" aria-hidden="true" />
                    <a href={link} target="_blank" rel="noopener noreferrer nofollow ugc" className="truncate font-medium hover:underline" style={{ color }}>
                      {link.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                    </a>
                  </li>
                ) : null}
                {!staff ? (
                  <li className="flex items-center gap-2">
                    <Trophy className="size-4 shrink-0 text-black/45" aria-hidden="true" />
                    Level {m.level} · {m.points} {m.points === 1 ? "point" : "points"}
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
        </article>
      </div>
    </PortalShell>
  );
}
