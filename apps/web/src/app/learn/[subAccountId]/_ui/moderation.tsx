"use client";

import type { ModeratorQueue } from "@asr/core";
import { Check, MoreHorizontal, ShieldCheck, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { modClosePollAction, modDecideJoinAction, modDecidePostAction, modDeleteCommentAction, modDeletePostAction, modPinAction } from "../actions";

// Moderating in the portal (docs/COMMUNITY.md "Roles and moderation"): owners, admins and moderators pin, delete,
// close polls and approve what waits, right where members see it. The server checks the role again on every action.

function useRun() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const run = (fn: () => Promise<{ error?: string }>, done?: string, then?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.error) return void toast.error(r.error);
      if (done) toast.success(done);
      if (then) then();
      else router.refresh();
    });
  return { busy, run };
}

/** The "…" menu on a post for moderators. */
export function ModPostMenu({ sub, postId, pinned, poll, canDelete, after }: { sub: string; postId: string; pinned: boolean; poll: { closed: boolean } | null; canDelete: boolean; /** Where to go once the post is deleted (its own page). */ after?: string }) {
  const { busy, run } = useRun();
  const router = useRouter();
  const item = "block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-black/[0.04] disabled:opacity-50";
  const [open, setOpen] = useState(false);
  const go: typeof run = (...args) => {
    setOpen(false);
    run(...args);
  };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={box} className="relative" data-mod-menu>
      <button type="button" aria-label="Moderate this post" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex size-8 items-center justify-center rounded-full text-black/45 hover:bg-black/[0.05] hover:text-black">
        <MoreHorizontal className="size-4" />
      </button>
      {open ? (
      <div className="absolute right-0 z-20 mt-1 w-48 rounded-xl bg-white p-1 shadow-lg ring-1 ring-black/10">
        <p className="flex items-center gap-1.5 px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-black/40 uppercase"><ShieldCheck className="size-3.5" /> Moderate</p>
        <button type="button" disabled={busy} className={item} onClick={() => go(() => modPinAction(sub, postId, !pinned), pinned ? "Unpinned." : "Pinned to the top.")}>
          {pinned ? "Unpin" : "Pin to the top"}
        </button>
        {poll ? (
          <button type="button" disabled={busy} className={item} onClick={() => go(() => modClosePollAction(sub, postId, !poll.closed), poll.closed ? "The poll is open again." : "Poll closed.")}>
            {poll.closed ? "Open the poll again" : "Close the poll"}
          </button>
        ) : null}
        {canDelete ? (
          <button
            type="button"
            disabled={busy}
            className={`${item} text-red-600 hover:bg-red-50`}
            onClick={() => confirm("Delete this post for everyone? Its comments go with it.") && go(() => modDeletePostAction(sub, postId), "Post deleted.", after ? () => router.push(after) : undefined)}
          >
            Delete post
          </button>
        ) : null}
      </div>
      ) : null}
    </div>
  );
}

export function ModDeleteComment({ sub, commentId }: { sub: string; commentId: string }) {
  const { busy, run } = useRun();
  return (
    <button type="button" disabled={busy} className="text-red-600 hover:underline disabled:opacity-50" onClick={() => confirm("Delete this comment for everyone?") && run(() => modDeleteCommentAction(sub, commentId), "Comment deleted.")}>
      Remove
    </button>
  );
}

const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Posts and join requests waiting for a moderator, at the top of the feed. */
export function ModQueue({ sub, queue, color }: { sub: string; queue: ModeratorQueue; color: string }) {
  const { busy, run } = useRun();
  const n = queue.posts.length + queue.requests.length;
  if (!n) return null;
  const buttons = (approve: () => void, decline: () => void, what: string) => (
    <div className="mt-3 flex gap-2">
      <button type="button" disabled={busy} onClick={approve} aria-label={`Approve ${what}`} className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" style={{ backgroundColor: color }}>
        <Check className="size-4" /> Approve
      </button>
      <button type="button" disabled={busy} onClick={decline} aria-label={`Decline ${what}`} className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm text-black/60 ring-1 ring-black/10 hover:bg-black/[0.03] disabled:opacity-50">
        <X className="size-4" /> Decline
      </button>
    </div>
  );
  return (
    <details open className="rounded-2xl bg-amber-50/80 ring-1 ring-amber-200" data-testid="mod-queue">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold text-amber-900 [&::-webkit-details-marker]:hidden">
        <ShieldCheck className="size-4" /> Waiting for a moderator ({n})
      </summary>
      <div className="space-y-2 px-3 pb-3">
        {queue.requests.map((r) => (
          <article key={r.id} data-mod-request className="rounded-xl bg-white p-3 text-sm shadow-xs ring-1 ring-black/5">
            <p><span className="font-semibold">{r.author.name}</span> <span className="text-black/50">asked to join · {TIME.format(new Date(r.created_at))}</span></p>
            {r.questions.length ? (
              <dl className="mt-2 space-y-1">
                {r.questions.map((q, i) => (
                  <div key={i}><dt className="text-xs text-black/50">{q}</dt><dd className="whitespace-pre-wrap">{r.answers[i] ?? ""}</dd></div>
                ))}
              </dl>
            ) : null}
            {buttons(
              () => run(() => modDecideJoinAction(sub, r.id, true), `${r.author.name} is in the group now.`),
              () => run(() => modDecideJoinAction(sub, r.id, false), "Request declined."),
              `${r.author.name}'s request`,
            )}
          </article>
        ))}
        {queue.posts.map((q) => (
          <article key={q.id} data-mod-pending className="rounded-xl bg-white p-3 text-sm shadow-xs ring-1 ring-black/5">
            <p><span className="font-semibold">{q.author.name}</span> <span className="text-black/50">in # {q.channel} · {TIME.format(new Date(q.created_at))}</span></p>
            {q.title ? <h3 className="mt-1.5 font-semibold">{q.title}</h3> : null}
            <p className="mt-1 line-clamp-6 whitespace-pre-wrap text-black/75">{q.body}</p>
            {q.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- a member's upload
              <img src={q.image_url} alt="" loading="lazy" className="mt-2 max-h-52 rounded-lg object-cover" />
            ) : null}
            {buttons(
              () => run(() => modDecidePostAction(sub, q.id, true), "Approved. It's in the feed now."),
              () => confirm("Decline this post? It's deleted, and the member can post again.") && run(() => modDecidePostAction(sub, q.id, false), "Declined."),
              `${q.author.name}'s post`,
            )}
          </article>
        ))}
      </div>
    </details>
  );
}
