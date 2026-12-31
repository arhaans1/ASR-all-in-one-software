"use client";

import type { CommMessage, CommPerson } from "@asr/core/comm-hub-client";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Avatar, cn } from "@/components/ui";
import { BACK_EVENT } from "@/lib/native-bridge";

const ALL = "all";
/** The popover's most height, and its gap to the emojis and the window's edges. */
const PANEL_PX = 352;
const GAP_PX = 8;

/** Where it opens on a computer: under the emojis, or over them where there's more room. Kept inside the window by its classes. */
function beside(r: DOMRect, end: boolean): CSSProperties {
  const [below, above] = [window.innerHeight - r.bottom - 2 * GAP_PX, r.top - 2 * GAP_PX];
  const under = below >= Math.min(PANEL_PX, above);
  return {
    "--panel-x": end ? `calc(${r.right}px - 20rem)` : `${r.left}px`,
    "--panel-top": under ? `${r.bottom + GAP_PX}px` : "auto",
    "--panel-bottom": under ? "auto" : `${window.innerHeight - r.top + GAP_PX}px`,
    "--panel-max": `${Math.min(PANEL_PX, under ? below : above)}px`,
  } as CSSProperties;
}

/**
 * Who reacted to a message, as in WhatsApp (docs/COMM-HUB.md "Reactions"): "All" and a tab per emoji, each with its count.
 * Your own row takes your reaction back. A sheet from the bottom on a phone, a popover at the emojis from `sm` up. It's
 * a modal dialog in both: focus stays inside, and Escape or a press beside it closes it.
 */
export function ReactionPanel({ m, me, byId, at, end, onRemove, onClose, onClosed }: {
  m: CommMessage;
  me: string;
  byId: Map<string, CommPerson>;
  /** The emoji that was pressed. */
  at: DOMRect;
  /** Your own message: lined up with the emojis' right side. */
  end: boolean;
  /** Absent where you can't react (an archived chat): then your row is only shown. */
  onRemove?: (emoji: string) => void;
  onClose: () => void;
  /** Closed: puts the focus back. */
  onClosed: () => void;
}) {
  const [picked, setPicked] = useState(ALL);
  const [place] = useState(() => beside(at, end));
  const id = useId();
  const tabs = useRef<HTMLDivElement>(null);
  const total = m.reactions.reduce((n, r) => n + r.users.length, 0);
  const all = [{ key: ALL, label: "All", n: total }, ...m.reactions.map((r) => ({ key: r.emoji, label: r.emoji, n: r.users.length }))];
  // An emoji's last reaction can go while its tab is open.
  const tab = all.some((t) => t.key === picked) ? picked : ALL;
  const rows = m.reactions.filter((r) => tab === ALL || r.emoji === tab).flatMap((r) => r.users.map((user) => ({ user, emoji: r.emoji })));
  rows.sort((a, b) => Number(b.user === me) - Number(a.user === me)); // you first

  useEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab]);

  // The phone app's Back button closes it and stays on the page.
  const close = useRef(onClose);
  useEffect(() => void (close.current = onClose));
  useEffect(() => {
    const onBack = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener(BACK_EVENT, onBack);
    return () => window.removeEventListener(BACK_EVENT, onBack);
  }, []);

  function onKeyDown(e: ReactKeyboardEvent) {
    const i = all.findIndex((t) => t.key === tab);
    const to = { ArrowRight: (i + 1) % all.length, ArrowLeft: (i + all.length - 1) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPicked(all[to]!.key);
    tabs.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  }

  return (
    <DialogPrimitive.Root open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 animate-in sm:bg-transparent" />
        <DialogPrimitive.Content
          data-reaction-panel
          aria-describedby={undefined}
          style={place}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            onClosed();
          }}
          className={cn(
            "fixed z-50 flex flex-col overflow-hidden border border-line bg-surface text-ink shadow-lg animate-in",
            "inset-x-0 bottom-0 max-h-[70dvh] rounded-t-2xl pb-[env(safe-area-inset-bottom)]",
            "sm:inset-x-auto sm:top-(--panel-top) sm:bottom-(--panel-bottom) sm:left-[clamp(0.5rem,var(--panel-x),100vw-20.5rem)] sm:max-h-(--panel-max) sm:w-80 sm:rounded-2xl sm:pb-0",
          )}
        >
          <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong sm:hidden" />
          <DialogPrimitive.Title className="sr-only">Who reacted</DialogPrimitive.Title>
          <div className="flex shrink-0 items-center gap-1 border-b border-line pr-2">
            <div ref={tabs} role="tablist" aria-label="Reactions" onKeyDown={onKeyDown} className="no-scrollbar flex min-w-0 flex-1 scroll-px-4 overflow-x-auto px-4">
              {all.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  id={`${id}-${t.key}`}
                  aria-selected={t.key === tab}
                  aria-controls={`${id}-list`}
                  tabIndex={t.key === tab ? 0 : -1}
                  onClick={() => setPicked(t.key)}
                  className={cn(
                    "inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm tabular-nums -outline-offset-4!",
                    t.key === tab ? "border-chat-accent font-semibold text-ink" : "border-transparent text-muted hover:text-ink",
                  )}
                >
                  <span className={cn(t.key !== ALL && "text-base leading-none")}>{t.label}</span> {t.n}
                </button>
              ))}
            </div>
            <DialogPrimitive.Close className="shrink-0 rounded-full p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Close"><X className="size-4" /></DialogPrimitive.Close>
          </div>
          <div role="tabpanel" id={`${id}-list`} aria-labelledby={`${id}-${tab}`} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
            <ul>
              {rows.map(({ user, emoji }) => {
                const mine = user === me;
                const name = byId.get(user)?.name ?? "Someone";
                const remove = mine ? onRemove : undefined;
                const row = (
                  <>
                    <span aria-hidden className="inline-flex shrink-0"><Avatar name={name} size="md" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{mine ? "You" : name}</span>
                      {remove ? <span className="block text-xs text-muted">Tap to remove</span> : null}
                    </span>
                    <span className="shrink-0 text-xl leading-none">{emoji}</span>
                  </>
                );
                const look = "flex min-h-12 w-full items-center gap-3 rounded-xl px-2.5 py-1.5 text-left";
                return (
                  <li key={`${user}-${emoji}`} data-reacted={mine ? "you" : "other"}>
                    {remove ? (
                      <button type="button" onClick={() => remove(emoji)} className={cn(look, "-outline-offset-2! hover:bg-surface-muted")}>{row}</button>
                    ) : (
                      <div className={look}>{row}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
