"use client";

import type { NameBadge } from "@asr/core";
import { Suspense, use } from "react";
import { BadgePicture } from "./badge-picture";

/** How many show beside a name; the rest are "+2" (all of them are on the member's profile). */
const SHOWN = 3;

/** A member's earned badges as small pictures beside their name (posts, comments, leaderboard, members). */
export function MemberBadges({ badges, className = "", most = SHOWN }: { badges: NameBadge[] | null | undefined; className?: string; /** Fewer where there's little room. */ most?: number }) {
  if (!badges?.length) return null;
  const more = badges.length - most;
  return (
    <span data-member-badges role="img" aria-label={`Badges: ${badges.map((b) => b.name).join(", ")}`} className={`inline-flex shrink-0 items-center gap-0.5 ${className}`}>
      {badges.slice(0, most).map((b) => (
        <span key={b.id} title={b.name} className="inline-flex">
          <BadgePicture badge={b} size={18} />
        </span>
      ))}
      {more > 0 ? (
        <span title={badges.slice(most).map((b) => b.name).join(", ")} className="px-0.5 text-[13px] leading-none font-semibold text-[var(--muted)]">
          +{more}
        </span>
      ) : null}
    </span>
  );
}

function Loaded({ all, id, className, most }: { all: Promise<Record<string, NameBadge[]>>; id: string; className?: string; most?: number }) {
  return <MemberBadges badges={use(all)[id]} className={className} most={most} />;
}

/** The same, from a page's badges still being read (nameBadgesFor): the page shows first, the pictures come in after. */
export function NameBadges({ all, id, className, most }: { all: Promise<Record<string, NameBadge[]>>; id: string | null | undefined; className?: string; most?: number }) {
  if (!id) return null;
  return (
    <Suspense fallback={null}>
      <Loaded all={all} id={id} className={className} most={most} />
    </Suspense>
  );
}
