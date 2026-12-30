"use client";

import { toggleChatMark, type ChatMark } from "@asr/core/chat-format";
import { Bold, Italic, Strikethrough, Underline } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";

/** A small button under a message box, bigger under a finger. */
export const TOOL = "grid size-7 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-50 pointer-coarse:size-9";
/** A round button inside the message box. */
export const BOX_TOOL = "grid size-[34px] shrink-0 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-ink disabled:opacity-50";

const TOOLS: { k: ChatMark; label: string; keys: string; typed: string; Icon: typeof Bold }[] = [
  { k: "b", label: "Bold", keys: "Ctrl+B", typed: "*bold*", Icon: Bold },
  { k: "i", label: "Italic", keys: "Ctrl+I", typed: "_italic_", Icon: Italic },
  { k: "u", label: "Underline", keys: "Ctrl+U", typed: "__underline__", Icon: Underline },
  { k: "s", label: "Strikethrough", keys: "Ctrl+Shift+X", typed: "~strike~", Icon: Strikethrough },
];

/** Ctrl or Cmd with B, I or U, and with Shift+X for strikethrough. */
export function markOfKey(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): ChatMark | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  // The key's place on keyboards of other scripts (Hindi, Russian).
  const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace(/^Key/, "").toLowerCase();
  if (e.shiftKey) return key === "x" ? "s" : null;
  return key === "b" || key === "i" || key === "u" ? key : null;
}

/**
 * Puts one replacement into a text box as if it was typed, so Ctrl+Z takes it back, and selects `start` to `end`.
 * The box's own onChange hears of it; `change` is for browsers that can't.
 */
export function replaceInBox(el: HTMLTextAreaElement, r: { from: number; to: number; text: string; start: number; end: number }, change: (value: string, caret: number) => void) {
  el.focus();
  if (r.from !== r.to || r.text) {
    el.setSelectionRange(r.from, r.to);
    const value = el.value.slice(0, r.from) + r.text + el.value.slice(r.to);
    const typed = r.text ? document.execCommand("insertText", false, r.text) : document.execCommand("delete");
    if (!typed || el.value !== value) {
      change(value, r.end);
      requestAnimationFrame(() => el.setSelectionRange(r.start, r.end));
      return;
    }
  }
  el.setSelectionRange(r.start, r.end);
}

/** Bold, italic, underline and strikethrough for a message box: the buttons' and the shortcuts' one way in. False: no room. */
export function markBox(el: HTMLTextAreaElement | null, k: ChatMark, max: number, change: (value: string, caret: number) => void): boolean {
  if (!el || el.readOnly) return true;
  const r = toggleChatMark(el.value, el.selectionStart, el.selectionEnd, k);
  if (el.value.length - (r.to - r.from) + r.text.length > max) return false;
  replaceInBox(el, r, change);
  return true;
}

/** The formatting buttons (docs/COMM-HUB.md "Formatting"). */
export function FormatBar({ area, disabled, onMark }: { area: RefObject<HTMLTextAreaElement | null>; disabled?: boolean; onMark: (k: ChatMark) => void }) {
  return (
    <div role="toolbar" aria-label="Formatting" className="flex items-center">
      {TOOLS.map(({ k, label, keys, typed, Icon }) => (
        <button key={k} type="button" disabled={disabled} aria-label={label} title={`${label} (${keys}), or type ${typed}`} onMouseDown={(e) => (area.current === document.activeElement ? e.preventDefault() : null)} onClick={() => onMark(k)} className={TOOL}>
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}
