"use client";

import { Loader2, Smile } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType, type RefObject } from "react";
import { isTouchDevice } from "@/lib/chat-enter";
import { TOOL } from "./format-bar";

type Picker = ComponentType<{ person: string; onPick: (emoji: string, keepOpen: boolean) => void }>;
const load = () => import("./emoji-picker").then((m) => m.default as Picker);

/**
 * "Emoji" under a message box (docs/COMM-HUB.md "Emoji"). The picker lies over the messages, so nothing moves. With a
 * mouse, picking one closes it and goes back to the box (Shift+click keeps it open); on a phone it stays open and the keyboard stays down.
 */
export function EmojiButton({ person, area, disabled, onPick, onProblem }: { person: string; area: RefObject<HTMLTextAreaElement | null>; disabled?: boolean; onPick: (emoji: string) => void; onProblem: (text: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [Picker, setPicker] = useState<Picker | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const close = (toBox: boolean) => {
    setOpen(false);
    if (toBox) area.current?.focus();
  };
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  async function toggle() {
    if (open) return close(false);
    onProblem(null);
    setOpen(true);
    if (Picker) return;
    try {
      const loaded = await load();
      setPicker(() => loaded);
    } catch {
      setOpen(false);
      onProblem("The emojis didn't load. Check your connection and try again.");
    }
  }

  return (
    // Not `relative`: the picker is placed over the whole message box.
    <div
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        e.stopPropagation();
        close(!isTouchDevice());
      }}
    >
      <button type="button" onClick={toggle} disabled={disabled} onPointerEnter={() => void load().catch(() => undefined)} aria-label="Emoji" aria-expanded={open} aria-haspopup="dialog" title="Emoji" className={TOOL}>
        <Smile className="size-4" />
      </button>
      {open ? (
        <div role="dialog" aria-label="Emojis" data-emoji-picker className="absolute bottom-full left-3 z-20 mb-1 flex h-[min(22rem,calc(var(--chat-height,100dvh)-12rem))] min-h-48 w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg">
          {Picker ? (
            <Picker
              person={person}
              onPick={(emoji, keepOpen) => {
                onPick(emoji);
                if (!keepOpen && !isTouchDevice()) close(true);
              }}
            />
          ) : (
            <span role="status" aria-label="Loading emojis" className="m-auto"><Loader2 className="size-5 animate-spin text-brand" /></span>
          )}
        </div>
      ) : null}
    </div>
  );
}
