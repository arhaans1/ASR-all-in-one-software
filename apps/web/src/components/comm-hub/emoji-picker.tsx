"use client";

import { Clock, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { cn } from "@/components/ui";
import { isTouchDevice } from "@/lib/chat-enter";
import { EMOJI_GROUPS, EMOJI_TONES, emojiPrefs, inTone, saveEmojiPrefs, searchEmoji, withRecent, type EmojiEntry } from "@/lib/emoji/emoji";
import data from "@/lib/emoji/emoji-data.json";
import { withTone } from "@/lib/emoji/tone";

const GROUPS = data as unknown as EmojiEntry[][];
const NAMES = new Map(GROUPS.flat().flatMap((e) => (e[3] ? EMOJI_TONES.map((_, t) => [withTone(e[0], t), e[1]] as const) : [[e[0], e[1]] as const])));
const TABS = GROUPS.map((g, i) => ({ icon: g[0]![0], label: EMOJI_GROUPS[i]! }));
const COLUMNS = 8;

/**
 * The emoji picker over a message box (docs/COMM-HUB.md "Emoji"): search, the ones used last, a tab per kind and skin
 * tones. Loaded only when it's first opened (emoji-button.tsx), names and all. One kind is drawn at a time, so it's quick on phones.
 */
export default function EmojiPicker({ person, onPick }: { person: string; onPick: (emoji: string, keepOpen: boolean) => void }) {
  const [prefs, setPrefs] = useState(() => emojiPrefs(person));
  // As they were when it opened: the row doesn't move under the finger.
  const [recent] = useState(prefs.recent);
  const [tab, setTab] = useState(recent.length ? -1 : 0);
  const [query, setQuery] = useState("");
  const [tones, setTones] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isTouchDevice()) search.current?.focus();
  }, []);
  useEffect(() => {
    grid.current?.scrollTo(0, 0);
  }, [tab, query]);

  const shown = useMemo(() => {
    if (query.trim()) return searchEmoji(GROUPS, query).map((e) => ({ emoji: inTone(e, prefs.tone), name: e[1] }));
    if (tab < 0) return recent.map((emoji) => ({ emoji, name: NAMES.get(emoji) ?? "emoji" }));
    return GROUPS[tab]!.map((e) => ({ emoji: inTone(e, prefs.tone), name: e[1] }));
  }, [query, tab, recent, prefs.tone]);

  const change = (next: typeof prefs) => {
    setPrefs(next);
    saveEmojiPrefs(person, next);
  };
  const pick = (emoji: string, keepOpen: boolean) => {
    change(withRecent(prefs, emoji));
    onPick(emoji, keepOpen);
  };

  function onGridKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[e.key];
    if (!step || !(e.target instanceof HTMLElement)) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const to = all.indexOf(e.target as HTMLButtonElement) + step;
    if (to < 0) search.current?.focus();
    else all[Math.min(to, all.length - 1)]?.focus();
  }

  const title = query.trim() ? "Results" : tab < 0 ? "Recently used" : TABS[tab]!.label;
  return (
    <>
      <div className="flex items-center gap-2 p-2">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                grid.current?.querySelector("button")?.focus();
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (query.trim() && shown[0]) pick(shown[0].emoji, false);
              }
            }}
            placeholder="Search emojis"
            aria-label="Search emojis"
            autoComplete="off"
            // 16 px on touch screens: iPhones zoom into anything smaller.
            className="h-9 w-full rounded-lg border border-line bg-surface pr-2 pl-8 text-sm text-ink outline-none placeholder:text-subtle focus:border-brand focus:ring-2 focus:ring-brand/20 pointer-coarse:text-base"
          />
        </label>
        <button
          type="button"
          onClick={() => setTones(!tones)}
          aria-expanded={tones}
          aria-label={`Skin tone: ${EMOJI_TONES[prefs.tone]}`}
          title="Skin tone"
          className="grid size-9 shrink-0 place-items-center rounded-lg text-xl leading-none hover:bg-surface-muted"
        >
          {withTone("👋", prefs.tone)}
        </button>
      </div>
      {tones ? (
        <div role="radiogroup" aria-label="Skin tone" className="flex justify-between border-y border-line bg-surface-muted px-2 py-1">
          {EMOJI_TONES.map((name, t) => (
            <button key={name} type="button" role="radio" aria-checked={prefs.tone === t} aria-label={name} title={name} onClick={() => (change({ ...prefs, tone: t }), setTones(false))} className={cn("grid size-9 place-items-center rounded-lg text-xl leading-none hover:bg-surface", prefs.tone === t && "bg-surface ring-1 ring-brand")}>
              {withTone("👋", t)}
            </button>
          ))}
        </div>
      ) : null}
      <div role="tablist" aria-label="Kinds of emoji" className="flex border-b border-line px-1">
        {[...(recent.length ? [{ icon: null, label: "Recently used", at: -1 }] : []), ...TABS.map((t, at) => ({ ...t, at }))].map((t) => {
          const on = !query.trim() && tab === t.at;
          return (
            <button key={t.label} type="button" role="tab" aria-selected={on} aria-label={t.label} title={t.label} onClick={() => (setTab(t.at), setQuery(""))} className={cn("grid h-9 min-w-0 flex-1 place-items-center border-b-2 text-base leading-none", on ? "border-brand" : "border-transparent opacity-60 hover:opacity-100")}>
              {t.icon ?? <Clock className="size-4 text-ink" aria-hidden />}
            </button>
          );
        })}
      </div>
      <div ref={grid} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2" onKeyDown={onGridKey}>
        <p className="px-1 pb-1 text-xs font-medium text-muted" role="status">{shown.length ? title : `No emoji for “${query.trim()}”.`}</p>
        <div
          className="grid grid-cols-8"
          data-emoji-grid
          onClick={(e: MouseEvent) => {
            const emoji = (e.target as Element).closest<HTMLElement>("[data-emoji]")?.dataset.emoji;
            if (emoji) pick(emoji, e.shiftKey);
          }}
        >
          {shown.map((x, i) => (
            <button key={x.emoji} type="button" data-emoji={x.emoji} tabIndex={i ? -1 : 0} aria-label={x.name} title={x.name} className="grid h-10 place-items-center rounded-lg text-2xl leading-none outline-none hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:ring-2 focus-visible:ring-brand">
              {x.emoji}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
