"use client";

import type { StudentEngagement } from "@asr/core";
import { Award, Gift, Share2, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { LevelBadge } from "../level-badge";
import { celebratedAction, engagementPulseAction } from "./actions";
import { eCard, eMuted, ePrimary, eSecondary } from "./styles";

type Celebration = StudentEngagement["celebrate"];
type Toast = { id: number; text: string };

/** A level's or badge's icon when it's an emoji (Lucide names would pull every icon into the page). */
const emoji = (icon: string | null | undefined) => (icon && !/^[a-z0-9-]+$/.test(icon) ? icon.trim().slice(0, 8) : null);

/** Only one pulse runs on a page, wherever it's mounted (the rail's leaderboard and the engagement pages). */
let running = false;
const CONFETTI = ["var(--primary)", "var(--secondary)", "var(--medal-gold, #d4a017)", "var(--success)", "var(--link)"];

/**
 * The member's points "pulse" (docs/COMMUNITY.md "Points"): checks their points when the page opens, every 45 seconds
 * while it's in view and when they come back to it; a rise shows a "+N points" toast, and a new level or badge shows the
 * celebration once (a second of confetti, then a card with Share; no confetti with reduced motion).
 */
export function EngagementPulse({ sub, shareUrl }: { sub: string; shareUrl: string }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [celebration, setCelebration] = useState<Celebration | null>(null);
  const [levelsTotal, setLevelsTotal] = useState(1);
  const [confetti, setConfetti] = useState(false);
  const [copied, setCopied] = useState(false);
  const owner = useRef(false);
  const dialog = useRef<HTMLDivElement>(null);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500);
  }, []);

  useEffect(() => {
    if (running) return;
    running = true;
    owner.current = true;
    const key = `asr_pts_${sub}`;
    let stop = false;
    let busy = false;
    const check = async () => {
      if (busy || stop || document.visibilityState !== "visible") return;
      busy = true;
      const r = await engagementPulseAction(sub).catch(() => null);
      busy = false;
      if (!r || stop) return;
      let prev: number | null = null;
      try {
        const v = sessionStorage.getItem(key);
        prev = v === null ? null : Number(v);
        sessionStorage.setItem(key, String(r.points));
      } catch {
        /* private mode: no toasts */
      }
      if (prev !== null && Number.isFinite(prev) && r.points > prev) toast(`+${r.points - prev} ${r.points - prev === 1 ? "point" : "points"}`);
      const c = r.celebrate;
      if (c && (c.level || c.badges.length)) {
        setLevelsTotal(r.levelsTotal);
        setCelebration(c);
        const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (!still) {
          setConfetti(true);
          setTimeout(() => setConfetti(false), 1000);
        }
        if (!r.preview) void celebratedAction(sub, c.level?.level ?? null, c.badges.map((b) => b.id));
      }
    };
    void check();
    const timer = setInterval(check, 45_000);
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop = true;
      running = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sub, toast]);

  useEffect(() => {
    if (!celebration || confetti) return;
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setCelebration(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [celebration, confetti]);

  const title = celebration?.level ? `Level ${celebration.level.level}${celebration.level.name ? `: ${celebration.level.name}` : ""}` : celebration?.badges[0] ? `New badge: ${celebration.badges[0].name}` : "";
  const share = async () => {
    const text = celebration?.level ? `I just reached ${title}!` : `I just earned the ${celebration?.badges[0]?.name ?? ""} badge!`;
    const url = new URL(shareUrl, window.location.href).href;
    try {
      if (navigator.share) await navigator.share({ title: text, text, url });
      else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* closed the share sheet */
    }
  };

  return (
    <>
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 lg:bottom-6">
        {toasts.map((t) => (
          <p
            key={t.id}
            data-points-toast
            className="flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-2 text-sm font-semibold text-[var(--primary-fg)] shadow-sm motion-safe:animate-[asr-toast_220ms_ease-out]"
          >
            <Sparkles className="size-4" aria-hidden="true" /> {t.text}
          </p>
        ))}
      </div>
      {celebration ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" role="presentation" onClick={() => setCelebration(null)}>
          {confetti ? (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
              {Array.from({ length: 36 }, (_, i) => (
                <span
                  key={i}
                  className="absolute top-[-12px] block h-3 w-2 rounded-[2px]"
                  style={{
                    left: `${(i * 97) % 100}%`,
                    backgroundColor: CONFETTI[i % CONFETTI.length],
                    animation: `asr-confetti 1000ms ${(i % 6) * 40}ms ease-in forwards`,
                    transform: `rotate(${(i * 47) % 360}deg)`,
                  }}
                />
              ))}
            </div>
          ) : (
            <div
              ref={dialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="celebration-title"
              tabIndex={-1}
              data-celebration
              onClick={(e) => e.stopPropagation()}
              className={`${eCard} relative w-full max-w-sm p-6 text-center outline-none motion-safe:animate-[asr-toast_200ms_ease-out]`}
            >
              <button type="button" aria-label="Close" onClick={() => setCelebration(null)} className="absolute top-2 right-2 flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-alt)]">
                <X className="size-5" aria-hidden="true" />
              </button>
              {celebration.level ? (
                <span className="mx-auto flex size-40 items-center justify-center rounded-full motion-safe:animate-[asr-badge_500ms_cubic-bezier(.2,1.4,.4,1)]" style={{ background: "radial-gradient(circle, var(--primary-soft) 0%, transparent 72%)" }}>
                  <LevelBadge
                    level={celebration.level.level}
                    look={{ name: celebration.level.name, badge: celebration.level.badge ?? null, badge_image_url: celebration.level.badge_image_url ?? null }}
                    total={Math.max(levelsTotal, celebration.level.level)}
                    size={136}
                    decorative
                  />
                </span>
              ) : (
                <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-[var(--primary-soft)] text-[var(--primary)]">
                  {emoji(celebration.badges[0]?.icon) ? (
                    <span aria-hidden="true" className="text-3xl">{emoji(celebration.badges[0]?.icon)}</span>
                  ) : (
                    <Award className="size-8" aria-hidden="true" />
                  )}
                </span>
              )}
              <h2 id="celebration-title" className="mt-4 text-xl font-bold leading-snug">
                {celebration.level ? "You levelled up!" : "You earned a badge!"}
              </h2>
              <p className="mt-1 font-semibold text-[var(--primary)]">{title}</p>
              {celebration.level?.reward ? (
                <p className="mx-auto mt-3 flex w-fit max-w-full items-start gap-2 rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] px-3 py-2 text-left text-sm font-medium">
                  <Gift className="mt-0.5 size-4 shrink-0 text-[var(--primary)]" aria-hidden="true" /> <span className="min-w-0 break-words">You unlocked: {celebration.level.reward}</span>
                </p>
              ) : null}
              {celebration.badges.length > (celebration.level ? 0 : 1) ? (
                <ul className="mt-3 flex flex-wrap justify-center gap-1.5">
                  {celebration.badges.slice(celebration.level ? 0 : 1).map((b) => (
                    <li key={b.id} className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-medium">
                      <Award className="size-3.5" aria-hidden="true" /> {b.name}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className={`mt-3 text-sm ${eMuted}`}>Keep posting, commenting and learning to climb the leaderboard.</p>
              <div className="mt-5 grid grid-cols-2 gap-2">
                <button type="button" onClick={share} className={ePrimary}>
                  <Share2 className="size-4" aria-hidden="true" /> {copied ? "Copied" : "Share"}
                </button>
                <button type="button" onClick={() => setCelebration(null)} className={eSecondary}>
                  Close
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
      <style>{`@keyframes asr-confetti{to{transform:translateY(105vh) rotate(540deg);opacity:.9}}@keyframes asr-toast{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}@keyframes asr-badge{from{opacity:0;transform:scale(.6) rotate(-8deg)}to{opacity:1;transform:none}}@media (prefers-reduced-motion:reduce){[data-points-toast],[data-celebration]{animation:none!important}}`}</style>
    </>
  );
}
