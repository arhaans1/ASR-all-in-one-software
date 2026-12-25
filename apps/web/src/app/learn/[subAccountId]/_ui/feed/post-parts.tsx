"use client";

import type { PostMedia, ReactionSummary, PostReportReason } from "@asr/core";
import { Bookmark, ChevronLeft, ChevronRight, Download, EyeOff, Eye, FileText, Flag, Link2, MessageCircle, MoreHorizontal, Share2, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { hideForMeAction, postFileLinkAction, postViewAction, reportAction, savePostAction } from "./actions";
import { Reactions } from "./reactions";

/** Closes a popover on outside click or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const fn = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", fn);
    document.addEventListener("keydown", fn);
    return () => {
      document.removeEventListener("mousedown", fn);
      document.removeEventListener("keydown", fn);
    };
  }, [open, close]);
  return box;
}

/** A post's text, cut at 6 lines with "See more" when it's longer. */
export function PostBody({ body, className = "" }: { body: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 2);
  }, [body, open]);
  if (!body) return null;
  return (
    <div className={className}>
      <p ref={ref} data-post-body className={`text-[15px] leading-[1.65] break-words whitespace-pre-wrap text-[var(--text)] opacity-90 ${open ? "" : "line-clamp-6"}`}>
        {body}
      </p>
      {long || open ? (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-1 min-h-11 text-sm font-semibold text-[var(--link,var(--primary))] hover:underline sm:min-h-0">
          {open ? "See less" : "See more"}
        </button>
      ) : null}
    </div>
  );
}

/** Up to 10 images: one big, or a grid with "+N" on the last tile; tap for the full-size viewer. */
export function MediaGrid({ images, alt }: { images: PostMedia[]; alt: string }) {
  const shown = images.filter((m) => m.url).slice(0, 10);
  const [at, setAt] = useState<number | null>(null);
  const n = shown.length;
  useEffect(() => {
    if (at === null) return;
    const fn = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAt(null);
      if (e.key === "ArrowRight") setAt((i) => (i === null ? i : (i + 1) % n));
      if (e.key === "ArrowLeft") setAt((i) => (i === null ? i : (i + n - 1) % n));
    };
    document.addEventListener("keydown", fn);
    return () => document.removeEventListener("keydown", fn);
  }, [at, n]);
  if (!n) return null;
  const tiles = shown.slice(0, n > 4 ? 4 : n);
  const extra = n - tiles.length;
  const grid = n === 1 ? "grid-cols-1" : n === 2 ? "grid-cols-2" : "grid-cols-2 grid-rows-2";
  return (
    <>
      <div data-media-grid={n} className={`mt-3 grid gap-1 overflow-hidden rounded-[var(--radius-control,12px)] ${grid} ${n > 1 ? "aspect-[4/3] sm:aspect-[16/10]" : ""}`}>
        {tiles.map((m, i) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setAt(i)}
            aria-label={`Open image ${i + 1} of ${n}`}
            className={`group relative block min-h-0 overflow-hidden bg-[var(--surface-alt)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--primary)] ${n === 3 && i === 0 ? "row-span-2" : ""}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- a member's upload or an https image the team chose */}
            <img src={m.url!} alt={n === 1 ? alt : ""} loading="lazy" decoding="async" width={m.width ?? undefined} height={m.height ?? undefined} className={`size-full object-cover motion-safe:transition-transform motion-safe:duration-200 group-hover:scale-[1.02] ${n === 1 ? "max-h-[28rem]" : ""}`} />
            {extra > 0 && i === tiles.length - 1 ? <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-2xl font-semibold text-white">+{extra}</span> : null}
          </button>
        ))}
      </div>
      {at !== null ? (
        <div role="dialog" aria-modal="true" aria-label={`Image ${at + 1} of ${n}`} data-lightbox className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-2 sm:p-8" onClick={() => setAt(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
          <img src={shown[at]!.url!} alt={alt} className="max-h-full max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
          <button type="button" autoFocus onClick={() => setAt(null)} aria-label="Close" className="absolute top-3 right-3 flex size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20">
            <X className="size-5" />
          </button>
          {n > 1 ? (
            <>
              <button type="button" onClick={(e) => (e.stopPropagation(), setAt((at + n - 1) % n))} aria-label="Previous image" className="absolute left-2 flex size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20">
                <ChevronLeft className="size-6" />
              </button>
              <button type="button" onClick={(e) => (e.stopPropagation(), setAt((at + 1) % n))} aria-label="Next image" className="absolute right-2 flex size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20">
                <ChevronRight className="size-6" />
              </button>
              <p className="absolute bottom-4 rounded-full bg-white/10 px-3 py-1 text-sm text-white tabular-nums">
                {at + 1} / {n}
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

const size = (n: number | null) => (n === null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const ext = (name: string | null) => (name?.split(".").pop() ?? "").toUpperCase();

/** A post's files (PDF, Word, Excel, PowerPoint): each opens through a 10-minute link. */
export function PostFiles({ sub, files }: { sub: string; files: PostMedia[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!files.length) return null;
  async function open(f: PostMedia) {
    setBusy(f.id);
    const r = await postFileLinkAction(sub, f.id);
    setBusy(null);
    if ("error" in r) return void toast.error(r.error);
    window.open(r.url, "_blank", "noopener");
  }
  return (
    <ul className="mt-3 space-y-1.5" aria-label="Files" data-post-files>
      {files.map((f) => (
        <li key={f.id}>
          <button type="button" onClick={() => open(f)} disabled={busy === f.id} className="flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-left hover:border-[var(--primary)] disabled:opacity-60 motion-safe:transition-colors motion-safe:duration-150">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-soft)] text-[var(--primary-ink)]">
              <FileText className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-[var(--text)]">{f.name ?? "File"}</span>
              <span className="block text-[13px] text-[var(--muted)]">
                {ext(f.name)}
                {f.size ? ` · ${size(f.size)}` : ""}
              </span>
            </span>
            <Download className="size-4 shrink-0 text-[var(--muted)]" aria-label="Open" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Counts one view when the post's own page opens. */
export function CountView({ sub, postId }: { sub: string; postId: string }) {
  useEffect(() => {
    const key = `asr-viewed:${postId}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {}
    void postViewAction(sub, postId);
  }, [sub, postId]);
  return null;
}

const REASONS: { id: PostReportReason; label: string; hint: string }[] = [
  { id: "spam", label: "Spam", hint: "Ads, scams or the same thing posted again and again" },
  { id: "harassment", label: "Harassment", hint: "Bullying, threats or attacks on someone" },
  { id: "inappropriate", label: "Inappropriate", hint: "Offensive, explicit or off-topic content" },
  { id: "other", label: "Something else", hint: "Tell the moderators below" },
];

/** "Report" for a post, comment or member: a reason and an optional note for the moderators. */
export function ReportDialog({ sub, target, onClose }: { sub: string; target: { type: "post" | "comment" | "member"; id: string }; onClose: () => void }) {
  const [reason, setReason] = useState<PostReportReason>("spam");
  const [note, setNote] = useState("");
  const [busy, start] = useTransition();
  useEffect(() => {
    const fn = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", fn);
    return () => document.removeEventListener("keydown", fn);
  }, [onClose]);
  const what = target.type === "member" ? "this member" : `this ${target.type}`;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="report-title" data-report-dialog className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onClick={onClose}>
      <form
        className="w-full max-w-md rounded-t-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] sm:rounded-[var(--radius-card,16px)]"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await reportAction(sub, target, reason, note);
            if ("error" in r) return void toast.error(r.error);
            toast.success(r.again ? "You've already reported this. The moderators have it." : "Thanks. The moderators will take a look.");
            onClose();
          });
        }}
      >
        <div className="flex items-center justify-between">
          <h2 id="report-title" className="text-lg font-semibold">
            Report {what}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-alt)]">
            <X className="size-5" />
          </button>
        </div>
        <p className="mt-1 text-sm text-[var(--muted)]">Only the moderators see reports. They won&apos;t tell anyone it was you.</p>
        <fieldset className="mt-4 space-y-2">
          <legend className="sr-only">Reason</legend>
          {REASONS.map((r) => (
            <label key={r.id} className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-[var(--radius-control,12px)] border p-3 ${reason === r.id ? "border-[var(--primary)] bg-[var(--primary-soft)]" : "border-[var(--border)]"}`}>
              <input type="radio" name="reason" value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} className="mt-1 accent-[var(--primary)]" />
              <span>
                <span className="block text-sm font-medium">{r.label}</span>
                <span className="block text-[13px] text-[var(--muted)]">{r.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="mt-3 block text-sm font-medium">
          Note (optional)
          <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} rows={3} maxLength={500} className="mt-1 w-full rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] p-2.5 text-base leading-relaxed text-[var(--text)] outline-none focus:border-[var(--primary)] sm:text-sm" />
          <span className="block text-right text-[13px] font-normal text-[var(--muted)] tabular-nums">{note.length}/500</span>
        </label>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-11 rounded-full px-4 text-sm font-medium text-[var(--muted)] hover:bg-[var(--surface-alt)]">
            Cancel
          </button>
          <button disabled={busy} className="h-11 rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-fg)] disabled:opacity-60">
            {busy ? "Sending…" : "Report"}
          </button>
        </div>
      </form>
    </div>
  );
}

/** The "…" menu every member sees on a post: save, copy the link, hide it for themselves, report it. */
export function PostMenu({ sub, postId, url, saved, onSaved, mine }: { sub: string; postId: string; url: string; saved: boolean; onSaved: (v: boolean) => void; mine: boolean }) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState(false);
  const router = useRouter();
  const [, start] = useTransition();
  const box = useDismiss(open, () => setOpen(false));
  const item = "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-[var(--text)] hover:bg-[var(--surface-alt)] focus-visible:bg-[var(--surface-alt)] focus-visible:outline-none";
  return (
    <div ref={box} className="relative" data-post-menu>
      <button type="button" aria-label="More options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-alt)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]">
        <MoreHorizontal className="size-5" />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-56 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-lg">
          <button role="menuitem" type="button" autoFocus className={item} onClick={() => (setOpen(false), toggleSave(sub, postId, saved, onSaved))}>
            <Bookmark className={`size-4 ${saved ? "fill-current" : ""}`} aria-hidden="true" /> {saved ? "Remove from Saved" : "Save post"}
          </button>
          <button
            role="menuitem"
            type="button"
            className={item}
            onClick={() => {
              setOpen(false);
              void navigator.clipboard?.writeText(new URL(url, location.href).toString()).then(() => toast.success("Link copied."), () => toast.error("Couldn't copy the link."));
            }}
          >
            <Link2 className="size-4" aria-hidden="true" /> Copy link
          </button>
          {!mine ? (
            <>
              <button
                role="menuitem"
                type="button"
                className={item}
                onClick={() => {
                  setOpen(false);
                  start(async () => {
                    const r = await hideForMeAction(sub, postId, true);
                    if (r.error) return void toast.error(r.error);
                    toast.success("Hidden. You won't see this post in your feed.", { action: { label: "Undo", onClick: () => void hideForMeAction(sub, postId, false).then(() => router.refresh()) } });
                    router.refresh();
                  });
                }}
              >
                <EyeOff className="size-4" aria-hidden="true" /> Hide for me
              </button>
              <button role="menuitem" type="button" className={`${item} text-[var(--danger)]`} onClick={() => (setOpen(false), setReport(true))}>
                <Flag className="size-4" aria-hidden="true" /> Report post
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {report ? <ReportDialog sub={sub} target={{ type: "post", id: postId }} onClose={() => setReport(false)} /> : null}
    </div>
  );
}

function toggleSave(sub: string, postId: string, saved: boolean, set: (v: boolean) => void) {
  set(!saved);
  void savePostAction(sub, postId, !saved).then((r) => {
    if ("error" in r) {
      set(saved);
      toast.error(r.error);
    } else toast.success(r.saved ? "Saved. Find it under Saved." : "Removed from Saved.");
  });
}

/** The row under a post: reactions, comments, views, share and bookmark, plus its "…" menu. */
export function PostActions({
  sub,
  postId,
  url,
  reactions,
  comments,
  views,
  saved: savedAtFirst,
  mine,
  menu = false,
}: {
  sub: string;
  postId: string;
  url: string;
  reactions: ReactionSummary;
  comments: number;
  views: number;
  saved: boolean;
  mine: boolean;
  /** Put the "…" menu in this row (the post page has it at the top). */
  menu?: boolean;
}) {
  const [saved, setSaved] = useState(savedAtFirst);
  useEffect(() => setSaved(savedAtFirst), [savedAtFirst]);
  async function share() {
    const full = new URL(url, location.href).toString();
    if (navigator.share) {
      try {
        await navigator.share({ url: full });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      }
    }
    await navigator.clipboard?.writeText(full).then(() => toast.success("Link copied."), () => toast.error("Couldn't copy the link."));
  }
  const btn = "inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm text-[var(--muted)] hover:bg-[var(--surface-alt)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] motion-safe:transition-colors motion-safe:duration-150";
  return (
    <div className="mt-2 -mb-2 -ml-3 flex flex-wrap items-center gap-0.5" data-post-actions>
      <Reactions sub={sub} target={{ type: "post", id: postId }} initial={reactions} />
      <Link href={url} className={btn} aria-label={comments === 1 ? "1 comment" : `${comments} comments`}>
        <MessageCircle className="size-4" aria-hidden="true" />
        <span className="tabular-nums">{comments || ""}</span>
        <span className="sr-only sm:not-sr-only">{comments ? (comments === 1 ? "comment" : "comments") : "Comment"}</span>
      </Link>
      {views > 0 ? (
        <span className="inline-flex h-11 items-center gap-1.5 px-2 text-sm text-[var(--muted)] tabular-nums" title="Views" aria-label={`${views} views`}>
          <Eye className="size-4" aria-hidden="true" /> {views}
        </span>
      ) : null}
      <span className="ml-auto flex items-center">
        <button type="button" onClick={share} className={btn} aria-label="Share">
          <Share2 className="size-4" aria-hidden="true" />
        </button>
        <button type="button" onClick={() => toggleSave(sub, postId, saved, setSaved)} aria-pressed={saved} aria-label={saved ? "Remove from Saved" : "Save post"} data-save className={`${btn} ${saved ? "text-[var(--primary-ink)]" : ""}`}>
          <Bookmark className={`size-4 ${saved ? "fill-current" : ""}`} aria-hidden="true" />
        </button>
        {menu ? <PostMenu sub={sub} postId={postId} url={url} saved={saved} onSaved={setSaved} mine={mine} /> : null}
      </span>
    </div>
  );
}
