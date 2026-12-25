import type { ShelfBadge } from "@asr/core";
import { Award, Check, Lock } from "lucide-react";
import { BadgePicture } from "../badge-picture";
import { NamedIcon } from "../icon";
import { eCard, eMuted } from "./styles";

/**
 * The Leaderboard page's Badges section (docs/COMMUNITY.md "Leaderboard page"): every badge of the community with its
 * picture and how it's earned; the member's own in full colour, the rest greyed out. The team has none to earn.
 */
export function BadgeShelf({ badges, earns }: { badges: ShelfBadge[]; earns: boolean }) {
  if (!badges.length) return null;
  const mine = badges.filter((b) => b.earned).length;
  return (
    <section aria-labelledby="badges" data-badge-shelf className="scroll-mt-20">
      <h2 id="badges" className="flex items-center gap-2 text-lg font-bold tracking-tight">
        <Award className="size-5 text-[var(--primary-ink)]" aria-hidden="true" /> Badges
      </h2>
      <p className={`mt-0.5 text-sm ${eMuted}`}>{earns ? `You've earned ${mine} of ${badges.length}` : "Every badge members can earn"}</p>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {badges.map((b) => {
          const grey = earns && !b.earned;
          // A picture shows as it is; any other icon by its name (pages can draw every Lucide icon, not just the common ones).
          const plain = !b.image_url && b.icon && /^[a-z0-9-]+$/.test(b.icon);
          const color = b.color && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : "var(--primary)";
          return (
            <li key={b.id} data-shelf-badge={b.id} data-earned={b.earned ? "true" : "false"} className={`${eCard} flex min-w-0 items-center gap-3.5 p-4`}>
              <span className={`flex shrink-0 ${grey ? "opacity-45 grayscale" : ""}`}>
                {plain ? (
                  <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-full" style={{ color, backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }}>
                    <NamedIcon name={b.icon} className="size-7" fallback={<Award className="size-7" />} />
                  </span>
                ) : (
                  <BadgePicture badge={b} size={56} />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <h3 className={`text-[15px] leading-snug font-semibold break-words ${grey ? "text-[var(--muted)]" : ""}`}>{b.name}</h3>
                <p className={`mt-0.5 text-sm leading-snug break-words ${eMuted}`}>{b.how}</p>
                {b.description && b.description !== b.how ? <p className={`mt-0.5 line-clamp-2 text-[13px] leading-snug break-words ${eMuted}`}>{b.description}</p> : null}
                {earns ? (
                  <p className={`mt-1.5 inline-flex items-center gap-1 text-[13px] font-semibold ${b.earned ? "text-[var(--success)]" : "text-[var(--muted)]"}`}>
                    {b.earned ? <Check className="size-3.5" aria-hidden="true" /> : <Lock className="size-3.5" aria-hidden="true" />}
                    {b.earned ? "Earned" : "Not yet"}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
