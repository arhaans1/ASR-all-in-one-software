"use client";

import { canEditMessage, type MessageFile, type ThreadMember, type ThreadMessage } from "@asr/core/member-messages-view";
import { Copy, Download, FileText, Flag, MoreHorizontal, Pencil, Reply, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LinkedText } from "@/components/linked-text";
import { duration, Face, fileSize, timeOf } from "./bits";

export type BubbleActions = {
  onReply: (m: ThreadMessage) => void;
  onEdit: (m: ThreadMessage) => void;
  onDelete: (m: ThreadMessage) => void;
  onReport: (m: ThreadMessage) => void;
};

/**
 * One message (docs/COMMUNITY.md "Messages"): the member's own on the right in the theme's main colour, others' on the
 * left on the card colour with a border; in groups the sender's name and face on the first of a run. Shows what it
 * replies to, its files, "edited", and "Message deleted". The "…" menu: Reply, Copy, Edit (own, 15 minutes), Delete
 * (own) and Report (others').
 */
export function Bubble({
  m,
  base,
  group,
  sender,
  first,
  seen,
  canSend,
  actions,
}: {
  m: ThreadMessage;
  base: string;
  group: boolean;
  sender: ThreadMember | undefined;
  first: boolean;
  seen: string | null;
  canSend: boolean;
  actions: BubbleActions;
}) {
  const [shown, setShown] = useState(false);
  if (m.kind === "system")
    return (
      <li data-message="system" className="my-2 flex justify-center px-6">
        <span className="rounded-full bg-[var(--surface-alt)] px-3 py-1 text-center text-xs text-[var(--muted)]">{m.body}</span>
      </li>
    );
  const name = sender?.name ?? "Former member";
  if (sender?.blocked && !m.mine && !shown)
    return (
      <li className="my-1 flex px-3 sm:px-4">
        <button type="button" onClick={() => setShown(true)} className="ml-10 min-h-9 rounded-full px-3 text-xs text-[var(--muted)] ring-1 ring-[var(--border)] hover:text-[var(--text)]">
          Message from a member you blocked · Show
        </button>
      </li>
    );
  const images = m.files.filter((f) => f.kind === "image");
  const others = m.files.filter((f) => f.kind !== "image");
  const mine = m.mine;
  return (
    <li data-message={mine ? "mine" : "theirs"} data-message-id={m.id} className={`group/msg flex gap-2 px-3 sm:px-4 ${first ? "mt-3" : "mt-0.5"} ${mine ? "justify-end" : "justify-start"}`}>
      {group && !mine ? <span className="w-8 shrink-0">{first ? <Face name={name} src={sender?.avatar_url} size="sm" /> : null}</span> : null}
      <div className={`flex max-w-[82%] min-w-0 flex-col sm:max-w-[70%] ${mine ? "items-end" : "items-start"}`}>
        {group && !mine && first ? <span className="mb-0.5 px-1 text-xs font-semibold text-[var(--muted)]">{name}</span> : null}
        <div className={`flex items-center gap-1 ${mine ? "flex-row-reverse" : ""}`}>
          <div
            className={`min-w-0 overflow-hidden rounded-[1.125rem] ${m.deleted ? "border border-dashed border-[var(--border)] bg-transparent text-[var(--muted)]" : mine ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"}`}
          >
            {m.deleted ? (
              <p className="px-3.5 py-2 text-sm italic">Message deleted</p>
            ) : (
              <>
                {m.reply_to ? (
                  <a href={`#m-${m.reply_to.id}`} className={`mx-1.5 mt-1.5 block rounded-xl border-l-[3px] px-2.5 py-1.5 text-xs ${mine ? "border-[var(--primary-fg)] bg-[var(--primary-fg)]/15" : "border-[var(--primary)] bg-[var(--surface-alt)]"}`}>
                    <span className="block font-semibold">{m.reply_to.name}</span>
                    <span className="line-clamp-2 opacity-80">{m.reply_to.deleted ? "Message deleted" : m.reply_to.body || (m.reply_to.kind === "image" ? "Photo" : m.reply_to.kind === "voice" ? "Voice message" : "File")}</span>
                  </a>
                ) : null}
                {images.length ? <Photos files={images} base={base} solo={!m.body && !others.length} /> : null}
                {others.map((f) => (
                  <FileCard key={f.id} f={f} base={base} mine={mine} />
                ))}
                {m.body ? <LinkedText text={m.body} className="px-3.5 py-2 text-[15px] leading-relaxed break-words whitespace-pre-wrap" linkClassName="underline underline-offset-2 [overflow-wrap:anywhere]" /> : null}
              </>
            )}
          </div>
          {!m.deleted ? <Menu m={m} canSend={canSend} actions={actions} /> : null}
        </div>
        <span id={`m-${m.id}`} className="mt-0.5 px-1 text-[11px] text-[var(--muted)]" suppressHydrationWarning>
          {timeOf(m.at)}
          {m.edited_at && !m.deleted ? " · edited" : ""}
          {seen ? <span data-seen className="font-medium"> · {seen}</span> : null}
        </span>
      </div>
    </li>
  );
}

function Menu({ m, canSend, actions }: { m: ThreadMessage; canSend: boolean; actions: BubbleActions }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const item = "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm hover:bg-[var(--surface-alt)] lg:min-h-9";
  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Message options"
        aria-expanded={open}
        className="flex size-9 items-center justify-center rounded-full text-[var(--muted)] opacity-100 transition-opacity duration-150 hover:bg-[var(--surface-alt)] focus-visible:opacity-100 motion-reduce:transition-none lg:opacity-0 lg:group-hover/msg:opacity-100"
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </button>
      {open ? (
        <div role="menu" className={`absolute top-9 z-20 w-44 rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-lg ${m.mine ? "right-0" : "left-0"}`}>
          {canSend ? (
            <button type="button" role="menuitem" className={item} onClick={run(() => actions.onReply(m))}>
              <Reply className="size-4" aria-hidden="true" /> Reply
            </button>
          ) : null}
          {m.body ? (
            <button type="button" role="menuitem" className={item} onClick={run(() => void navigator.clipboard?.writeText(m.body ?? ""))}>
              <Copy className="size-4" aria-hidden="true" /> Copy text
            </button>
          ) : null}
          {canSend && m.body && canEditMessage(m) ? (
            <button type="button" role="menuitem" className={item} onClick={run(() => actions.onEdit(m))}>
              <Pencil className="size-4" aria-hidden="true" /> Edit
            </button>
          ) : null}
          {m.mine ? (
            <button type="button" role="menuitem" className={`${item} text-[var(--danger)]`} onClick={run(() => actions.onDelete(m))}>
              <Trash2 className="size-4" aria-hidden="true" /> Delete
            </button>
          ) : (
            <button type="button" role="menuitem" className={item} onClick={run(() => actions.onReport(m))}>
              <Flag className="size-4" aria-hidden="true" /> Report
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

const fileHref = (base: string, f: MessageFile, download = false) => `${base}/messages/file/${f.id}${download ? "?download=1" : ""}`;

/** Photos as thumbnails (a grid for several); a tap opens them full size. */
function Photos({ files, base, solo }: { files: MessageFile[]; base: string; solo: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const one = files.length === 1;
  return (
    <>
      <div className={`${solo ? "" : "p-1"} ${one ? "" : "grid grid-cols-2 gap-1"}`}>
        {files.map((f, i) => (
          <button key={f.id} type="button" onClick={() => setOpen(i)} aria-label={`Open photo ${f.name}`} className="block overflow-hidden rounded-[0.875rem] bg-[var(--surface-alt)]">
            {/* eslint-disable-next-line @next/next/no-img-element -- a private photo behind the portal's own route */}
            <img
              src={fileHref(base, f)}
              alt={f.name}
              loading="lazy"
              data-message-photo
              width={f.width ?? undefined}
              height={f.height ?? undefined}
              className={`${one ? "max-h-80 w-auto max-w-full" : "aspect-square size-full"} object-cover`}
              style={one && f.width && f.height ? { aspectRatio: `${f.width} / ${f.height}` } : undefined}
            />
          </button>
        ))}
      </div>
      {open !== null ? <Lightbox files={files} base={base} index={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function Lightbox({ files, base, index, onClose }: { files: MessageFile[]; base: string; index: number; onClose: () => void }) {
  const [i, setI] = useState(index);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setI((v) => Math.min(files.length - 1, v + 1));
      if (e.key === "ArrowLeft") setI((v) => Math.max(0, v - 1));
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [files.length, onClose]);
  const f = files[i]!;
  return (
    <div role="dialog" aria-modal="true" aria-label={f.name} data-lightbox className="fixed inset-0 z-[60] flex flex-col bg-[#000]/90 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" onClick={onClose}>
      <div className="flex items-center justify-end gap-1 p-2" onClick={(e) => e.stopPropagation()}>
        <a href={fileHref(base, f, true)} aria-label="Download" className="flex size-11 items-center justify-center rounded-full text-[#fff]/80 hover:bg-[#fff]/10 hover:text-[#fff]">
          <Download className="size-5" aria-hidden="true" />
        </a>
        <button ref={close} type="button" onClick={onClose} aria-label="Close" className="flex size-11 items-center justify-center rounded-full text-[#fff]/80 hover:bg-[#fff]/10 hover:text-[#fff]">
          <X className="size-6" aria-hidden="true" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- a private photo behind the portal's own route */}
        <img src={fileHref(base, f)} alt={f.name} className="max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
      </div>
      {files.length > 1 ? <p className="pb-3 text-center text-sm text-[#fff]/70">{`${i + 1} of ${files.length}`}</p> : null}
    </div>
  );
}

/** A document as a card to download; audio and voice notes as a player. */
function FileCard({ f, base, mine }: { f: MessageFile; base: string; mine: boolean }) {
  if (f.kind === "voice" || f.mime.startsWith("audio/"))
    return (
      <div data-message-audio className="px-2 pt-2 pb-1">
        <audio controls preload="none" src={fileHref(base, f)} className="h-10 w-60 max-w-full" aria-label={f.kind === "voice" ? "Voice message" : f.name} />
        <p className="px-1 text-[11px] opacity-75">{f.kind === "voice" ? `Voice message · ${duration(f.duration_ms)}` : f.name}</p>
      </div>
    );
  return (
    <a href={fileHref(base, f, true)} data-message-file={f.name} className={`m-1.5 flex min-h-14 items-center gap-3 rounded-xl px-3 py-2 ${mine ? "bg-[var(--primary-fg)]/15 hover:bg-[var(--primary-fg)]/20" : "bg-[var(--surface-alt)] hover:opacity-90"}`}>
      <FileText className="size-6 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{f.name}</span>
        <span className="text-xs opacity-75">{fileSize(f.size)}</span>
      </span>
      <Download className="size-4 shrink-0 opacity-75" aria-hidden="true" />
    </a>
  );
}
