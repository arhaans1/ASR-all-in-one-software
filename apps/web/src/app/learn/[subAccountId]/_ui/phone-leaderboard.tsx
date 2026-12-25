import { ChevronRight, Trophy } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { weekBoard } from "./board-data";
import { eCard, eMuted } from "./engagement/styles";
import { Avatar } from "./level";
import { levelLooksFor } from "./load";
import { Coin, RankMark } from "./medal";

/** Phones and tablets: this week's top three near the top of the feed (from 1024px the right rail has the whole card). */
export async function PhoneLeaderboard({ sub, href, color }: { sub: string; href: string; color: string }) {
  const { levels, rail } = await levelLooksFor(sub);
  if (!rail.some((b) => b.key === "leaderboard" && b.show)) return null;
  const card = await weekBoard(sub);
  if (!card) return null;
  const top = card.top.slice(0, 3);
  return (
    <section aria-label="Leaderboard" data-phone-leaderboard className={`${eCard} p-4 lg:hidden`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <Trophy className="size-4 text-[var(--medal-gold,#d4a017)]" aria-hidden="true" /> {top.length ? "Top this week" : "Leaderboard"}
        </h2>
        <Link href={href} className="-my-2 -mr-2 flex h-11 items-center gap-0.5 px-2 text-sm font-semibold text-[var(--link)]">
          View all <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
      {top.length ? (
        <ol className="mt-2 grid grid-cols-3 gap-2">
          {top.map((r) => (
            <li key={r.contact_id ?? `rank-${r.rank}-${r.name}`} className={`flex min-w-0 flex-col items-center rounded-[var(--radius-control,12px)] px-1 py-2 text-center ${r.me ? "bg-[var(--primary-soft)]" : ""}`}>
              <span className="relative">
                <Avatar name={r.name} level={r.level} levels={levels} color={color} src={r.avatar_url} />
                <span className="absolute -top-2 -left-4 scale-75">
                  <RankMark rank={r.rank} />
                </span>
              </span>
              <span className="mt-1.5 w-full truncate text-[13px] font-semibold">{r.me ? "You" : r.name}</span>
              <span className={`flex items-center gap-1 text-[13px] tabular-nums ${eMuted}`}>
                <Coin className="size-3.5" /> {r.points.toLocaleString("en-IN")}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className={`mt-1 text-sm ${eMuted}`}>Nobody has points this week yet. Post, comment or finish a lesson to go first.</p>
      )}
    </section>
  );
}
