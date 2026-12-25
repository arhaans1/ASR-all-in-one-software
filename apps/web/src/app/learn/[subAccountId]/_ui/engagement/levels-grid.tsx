import { type LevelBoard, type LevelBoardRow } from "@asr/core";
import { Check, Circle, Gift, Lock, Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { NamedIcon } from "../icon";
import { Avatar } from "../level";
import { LevelBadge } from "../level-badge";
import { Coin } from "../medal";
import { stepHref, stepText, tierHref } from "./next-step";
import { eCard, eMuted, ePrimary } from "./styles";

const num = (n: number) => n.toLocaleString("en-IN");

/** A line of a level's rule, ticked once it's done. */
function Rule({ done, children, href }: { done: boolean; children: React.ReactNode; href?: string | null }) {
  return (
    <li className="flex items-start gap-2 text-sm leading-snug">
      {done ? <Check className="mt-0.5 size-4 shrink-0 text-[var(--success)]" aria-hidden="true" /> : <Circle className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />}
      <span className="min-w-0 break-words">
        {href && !done ? (
          <Link href={href} className="text-[var(--link)] underline-offset-2 hover:underline">
            {children}
          </Link>
        ) : (
          children
        )}
        {done ? <span className="sr-only"> (done)</span> : null}
      </span>
    </li>
  );
}

function LevelCardView({ l, total, base, color, earns }: { l: LevelBoardRow; total: number; base: string; color: string; earns: boolean }) {
  // The team has no level of its own: every level just shows its rule.
  const state = earns ? l.state : "open";
  const locked = state === "locked";
  const tier = l.tier;
  const upgrade = tier && !tier.held ? tierHref(tier, base) : null;
  // At the start everyone is on level 1 with nothing: names without points say little.
  const top = l.level === 1 ? l.top.filter((p) => p.points > 0) : l.top;
  return (
    <li
      data-level={l.level}
      data-level-state={state}
      aria-current={state === "current" ? "step" : undefined}
      className={`${eCard} relative flex min-w-0 flex-col p-5 ${state === "current" ? "ring-2 ring-[var(--primary)]" : ""}`}
    >
      <div className="flex items-start gap-4">
        <span className="relative flex size-20 shrink-0 items-center justify-center rounded-full" style={{ background: "radial-gradient(circle, var(--primary-soft) 0%, transparent 70%)" }}>
          <LevelBadge level={l.level} look={l} total={total} size={76} decorative />
        </span>
        <div className="min-w-0 flex-1 pt-1">
          <p className={`flex items-center justify-between gap-2 text-[13px] font-semibold ${eMuted}`}>
            <span>Level {l.level}</span>
            {state === "current" ? (
              <span className="rounded-full bg-[var(--primary)] px-2 py-0.5 text-[13px] text-[var(--primary-fg)]">You're here</span>
            ) : state === "finished" ? (
              <span className="inline-flex items-center gap-1 text-[var(--success)]">
                <Check className="size-3.5" aria-hidden="true" /> Finished
              </span>
            ) : locked ? (
              <span className="inline-flex items-center gap-1">
                <Lock className="size-3.5" aria-hidden="true" /> Locked
              </span>
            ) : null}
          </p>
          <h3 className="mt-0.5 text-base leading-snug font-bold break-words">
            {l.icon ? (
              <span className="mr-1.5 inline-flex align-[-2px] text-[var(--primary-ink)]">
                <NamedIcon name={l.icon} className="size-4" />
              </span>
            ) : null}
            {l.name || `Level ${l.level}`}
          </h3>
          {l.description ? <p className={`mt-1 text-sm leading-snug break-words ${eMuted}`}>{l.description}</p> : null}
        </div>
      </div>

      <ul aria-label="How to unlock it" data-level-rule className="mt-4 space-y-1.5">
        {l.level === 1 ? (
          <Rule done={earns}>Everyone starts here</Rule>
        ) : (
          <>
            {l.unlock_mode === "steps" ? null : (
              <Rule done={earns && l.points_ok}>
                Reach {num(l.min_points)} {l.min_points === 1 ? "point" : "points"}
                {earns && !l.points_ok && l.points_left > 0 ? <span className={eMuted}> ({num(l.points_left)} to go)</span> : null}
              </Rule>
            )}
            {l.unlock_mode === "points"
              ? null
              : l.steps.length
                ? l.steps.map((s, i) => (
                    <Rule key={i} done={earns && s.done} href={stepHref(s, base)}>
                      {stepText(s)}
                    </Rule>
                  ))
                : <Rule done={false}>The team is adding this level's steps</Rule>}
            {tier ? <Rule done={tier.held}>Be a {tier.name} member</Rule> : null}
          </>
        )}
      </ul>

      {l.reward ? (
        <p data-level-reward className="mt-3 flex items-start gap-2 rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] px-3 py-2 text-sm leading-snug font-medium">
          <Gift className="mt-0.5 size-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" /> <span className="min-w-0 break-words">{l.reward}</span>
        </p>
      ) : null}
      {upgrade ? (
        <Link href={upgrade} data-level-upgrade className={`${ePrimary} mt-3 w-full text-center`}>
          <Lock className="size-4" aria-hidden="true" /> Unlock with {tier!.name}
        </Link>
      ) : null}

      <div className="mt-auto pt-4">
        <div className="border-t border-[var(--border)] pt-3">
          {top.length ? (
            <>
              <p className={`text-[13px] ${eMuted}`}>
                {num(l.members)} {l.members === 1 ? "member" : "members"} on this level
              </p>
              <ul className="mt-2 flex gap-2">
                {top.map((p, i) => (
                  <li key={p.contact_id ?? i} className="flex w-11 flex-col items-center" title={p.name}>
                    <span className={p.me ? "rounded-full ring-2 ring-[var(--primary)]" : ""}>
                      <Avatar name={p.hidden ? "?" : p.name} color={color} size="sm" src={p.avatar_url} />
                    </span>
                    <span className="sr-only">{p.me ? "You" : p.name}</span>
                    <span className={`mt-1 flex items-center gap-0.5 text-[13px] tabular-nums ${eMuted}`}>
                      <Coin className="size-3" /> {num(p.points)}
                      <span className="sr-only"> points</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : l.members ? (
            <p className={`text-sm ${eMuted}`}>{l.members === 1 ? "1 member is" : `${num(l.members)} members are`} getting started here</p>
          ) : (
            <p className="flex items-center gap-1.5 text-sm font-medium text-[var(--primary-ink)]">
              <Sparkles className="size-4" aria-hidden="true" /> Be the first to get here
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

/** Every level (docs/COMMUNITY.md "Leaderboard page"): its badge, real unlock rule, reward and who's on it. */
export function LevelsGrid({ board, base, color, earns }: { board: LevelBoard; base: string; color: string; earns: boolean }) {
  return (
    <section aria-labelledby="levels" data-levels-grid>
      <h2 id="levels" className="text-lg font-bold tracking-tight">Levels</h2>
      <p className={`mt-0.5 text-sm ${eMuted}`}>What each level takes, and who's there now.</p>
      <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {board.levels.map((l) => (
          <LevelCardView key={l.level} l={l} total={board.levels.length} base={base} color={color} earns={earns} />
        ))}
      </ul>
    </section>
  );
}
