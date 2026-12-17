"use client";

import type { Reaction, ReactionSummary, Reactor } from "@asr/core";
import { Heart, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { reactAction, reactorsAction } from "./actions";

/**
 * Reactions on a post or comment (docs/COMMUNITY.md "Reactions"). A tap is the heart (the old like); holding it (or
 * hovering on a computer, or the arrow keys' menu) opens the six reactions. The top three and the total show next to
 * it; tapping the total lists who reacted. Optimistic: the count changes at once and is corrected by the server.
 */
export const REACTION_EMOJI: Record<Reaction, { emoji: string; label: string }> = {
  like: { emoji: "❤️", label: "Like" },
  love: { emoji: "😍", label: "Love" },
  celebrate: { emoji: "🎉", label: "Celebrate" },
  laugh: { emoji: "😂", label: "Funny" },
  insightful: { emoji: "💡", label: "Insightful" },
  support: { emoji: "🙌", label: "Support" },
};
const ORDER = Object.keys(REACTION_EMOJI) as Reaction[];

function apply(s: ReactionSummary, emoji: Reaction | null): ReactionSummary {
  const counts = { ...s.counts };
  if (s.mine) counts[s.mine] = Math.max((counts[s.mine] ?? 1) - 1, 0);
  const next = emoji === s.mine ? null : emoji;
  if (next) counts[next] = (counts[next] ?? 0) + 1;
  const top = (Object.entries(counts) as [Reaction, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e]) => e);
  const total = Object.values(counts).reduce((a, n) => a + (n ?? 0), 0);
  return { total, counts, top, mine: next };
}

export function Reactions({ sub, target, initial, size = "md" }: { sub: string; target: { type: "post" | "comment"; id: string }; initial: ReactionSummary; size?: "md" | "sm" }) {
  const [s, setS] = useState(initial);
  const [picker, setPicker] = useState(false);
  const [who, setWho] = useState<Reactor[] | null>(null);
  const [, start] = useTransition();
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setS(initial), [initial]);
  useEffect(() => {
    if (!picker) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setPicker(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [picker]);

  function choose(emoji: Reaction | null) {
    setPicker(false);
    const before = s;
    setS(apply(s, emoji ?? s.mine));
    start(async () => {
      const r = await reactAction(sub, target, emoji ?? s.mine);
      if ("error" in r) {
        setS(before);
        toast.error(r.error);
      } else setS(r);
    });
  }
  async function showWho() {
    setWho([]);
    setWho(await reactorsAction(sub, target).catch(() => []));
  }

  const mine = s.mine ? REACTION_EMOJI[s.mine] : null;
  const noun = target.type === "comment" ? " comment" : "";
  const h = size === "sm" ? "h-9 text-[13px]" : "h-11 text-sm";
  return (
    <div
      ref={box}
      className="relative flex items-center"
      data-reactions={target.type}
      onMouseEnter={() => {
        if (window.matchMedia("(hover: hover)").matches) hover.current = setTimeout(() => setPicker(true), 450);
      }}
      onMouseLeave={() => {
        if (hover.current) clearTimeout(hover.current);
      }}
    >
      <button
        type="button"
        // "Like" / "Unlike" (and "… comment") as before reactions, so older tests and screen-reader habits still fit.
        aria-label={s.mine === "like" ? `Unlike${noun}` : s.mine ? `Your reaction: ${mine!.label}. Tap to take it back` : `Like${noun}`}
        aria-pressed={!!s.mine}
        aria-haspopup="menu"
        className={`inline-flex ${h} items-center gap-1.5 rounded-full px-3 font-medium select-none hover:bg-[var(--surface-alt)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] motion-safe:transition-colors motion-safe:duration-150 ${s.mine ? "text-[var(--danger)]" : "text-[var(--muted)]"}`}
        onPointerDown={() => {
          held.current = false;
          hold.current = setTimeout(() => {
            held.current = true;
            setPicker(true);
          }, 450);
        }}
        onPointerUp={() => hold.current && clearTimeout(hold.current)}
        onPointerLeave={() => hold.current && clearTimeout(hold.current)}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          if (held.current) return void (held.current = false);
          choose(s.mine ? s.mine : "like");
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            setPicker(true);
          }
        }}
      >
        {mine && s.mine !== "like" ? <span aria-hidden="true" className="text-base leading-none">{mine.emoji}</span> : <Heart className={`size-4 ${s.mine ? "fill-current" : ""}`} aria-hidden="true" />}
        <span>{mine ? mine.label : "Like"}</span>
      </button>
      {s.total > 0 ? (
        <button type="button" onClick={showWho} aria-label={`${s.total} ${s.total === 1 ? "reaction" : "reactions"}: see who reacted`} className={`inline-flex ${h} items-center gap-1 rounded-full px-2 text-[var(--muted)] tabular-nums hover:bg-[var(--surface-alt)] hover:text-[var(--text)]`}>
          <span className="flex -space-x-1" aria-hidden="true">
            {s.top.map((e) => (
              <span key={e} className="flex size-5 items-center justify-center rounded-full bg-[var(--surface)] text-[13px] ring-2 ring-[var(--surface)]">
                {REACTION_EMOJI[e].emoji}
              </span>
            ))}
          </span>
          {s.total}
        </button>
      ) : null}
      {picker ? (
        <div role="menu" aria-label="Reactions" className="absolute bottom-full left-0 z-30 mb-1 flex gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 shadow-lg motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150">
          {ORDER.map((e, i) => (
            <button
              key={e}
              role="menuitemradio"
              aria-checked={s.mine === e}
              aria-label={REACTION_EMOJI[e].label}
              title={REACTION_EMOJI[e].label}
              autoFocus={i === 0}
              type="button"
              onClick={() => choose(e === s.mine ? null : e)}
              onKeyDown={(ev) => {
                const items = [...(ev.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
                if (ev.key === "ArrowRight") items[(i + 1) % items.length]?.focus();
                if (ev.key === "ArrowLeft") items[(i + items.length - 1) % items.length]?.focus();
              }}
              className={`flex size-11 items-center justify-center rounded-full text-2xl hover:bg-[var(--surface-alt)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] motion-safe:transition-transform motion-safe:duration-150 motion-safe:hover:scale-110 ${s.mine === e ? "bg-[var(--primary-soft)]" : ""}`}
            >
              {REACTION_EMOJI[e].emoji}
            </button>
          ))}
        </div>
      ) : null}
      {who ? (
        <div role="dialog" aria-modal="true" aria-label="Who reacted" className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={() => setWho(null)}>
          <div className="max-h-[70vh] w-full max-w-sm overflow-auto rounded-t-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:rounded-[var(--radius-card,16px)]" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-[var(--text)]">Reactions</h2>
              <button type="button" autoFocus onClick={() => setWho(null)} aria-label="Close" className="flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-alt)]">
                <X className="size-5" />
              </button>
            </div>
            {who.length === 0 ? (
              <ul className="space-y-2" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <li key={i} className="h-10 rounded-[var(--radius-control,12px)] bg-[var(--surface-alt)] motion-safe:animate-pulse" />
                ))}
              </ul>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {who.map((r) => (
                  <li key={r.contact_id} className="flex min-h-11 items-center gap-3 py-1.5 text-sm text-[var(--text)]">
                    <span aria-label={REACTION_EMOJI[r.emoji].label} className="text-lg">
                      {REACTION_EMOJI[r.emoji].emoji}
                    </span>
                    {r.name}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
