"use client";

import type { ModeratorQueue, ModReport } from "@asr/core";
import { Check, EyeOff, Flag, ShieldCheck, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { modClosePollAction, modDecideJoinAction, modDecidePostAction, modDeleteCommentAction, modDeletePostAction, modPinAction } from "../actions";
import { modHideAction, modResolveReportAction } from "./feed/actions";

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
export function ModPostMenu({ sub, postId, pinned, poll, canDelete, after, hidden }: { sub: string; postId: string; pinned: boolean; poll: { closed: boolean } | null; canDelete: boolean; /** Where to go once the post is deleted (its own page). */ after?: string; /** Hidden from members by a moderator (Phase 2); undefined: no Hide item. */ hidden?: boolean }) {
  const { busy, run } = useRun();
  const router = useRouter();
  const item = "block min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-black/[0.04] disabled:opacity-50";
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
      <button type="button" aria-label="Moderate this post" title="Moderate" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-black/[0.05] hover:text-black">
        <ShieldCheck className="size-[18px]" />
      </button>
      {open ? (
      <div className="absolute right-0 z-20 mt-1 w-48 rounded-xl bg-white p-1 shadow-lg ring-1 ring-black/10">
        <p className="flex items-center gap-1.5 px-3 pt-1.5 pb-1 text-[13px] font-semibold tracking-wide text-[var(--muted)] uppercase"><ShieldCheck className="size-3.5" /> Moderate</p>
        <button type="button" disabled={busy} className={item} onClick={() => go(() => modPinAction(sub, postId, !pinned), pinned ? "Unpinned." : "Pinned to the top.")}>
          {pinned ? "Unpin" : "Pin to the top"}
        </button>
        {poll ? (
          <button type="button" disabled={busy} className={item} onClick={() => go(() => modClosePollAction(sub, postId, !poll.closed), poll.closed ? "The poll is open again." : "Poll closed.")}>
            {poll.closed ? "Open the poll again" : "Close the poll"}
          </button>
        ) : null}
        {hidden !== undefined ? (
          <button type="button" disabled={busy} className={item} onClick={() => go(() => modHideAction(sub, { type: "post", id: postId }, !hidden), hidden ? "Members can see it again." : "Hidden from members.")}>
            {hidden ? "Unhide" : "Hide from members"}
          </button>
        ) : null}
        {canDelete ? (
          <button
            type="button"
            disabled={busy}
            className={`${item} text-[var(--danger)] hover:bg-red-50`}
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
    <button type="button" disabled={busy} className="text-[var(--danger)] hover:underline disabled:opacity-50" onClick={() => confirm("Delete this comment for everyone?") && run(() => modDeleteCommentAction(sub, commentId), "Comment deleted.")}>
      Remove
    </button>
  );
}

/** A moderator hides a comment from members, or shows it again (Phase 2). */
export function ModHideComment({ sub, commentId, hidden }: { sub: string; commentId: string; hidden: boolean }) {
  const { busy, run } = useRun();
  return (
    <button type="button" disabled={busy} data-mod-hide-comment className="hover:underline disabled:opacity-50" onClick={() => run(() => modHideAction(sub, { type: "comment", id: commentId }, !hidden), hidden ? "Members can see it again." : "Hidden from members.")}>
      {hidden ? "Unhide" : "Hide"}
    </button>
  );
}

const REASON: Record<string, string> = { spam: "Spam", harassment: "Harassment", inappropriate: "Inappropriate", other: "Other" };

/** Open reports in this community (Phase 2): resolve, dismiss, hide or delete what was reported. */
function ModReports({ sub, reports, base }: { sub: string; reports: ModReport[]; base?: string }) {
  const { busy, run } = useRun();
  const small = "inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm ring-1 ring-black/10 hover:bg-black/[0.03] disabled:opacity-50";
  return (
    <>
      {reports.map((r) => (
        <article key={r.report_id} data-mod-report className="rounded-xl bg-white p-3 text-sm shadow-xs ring-1 ring-black/5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[13px] font-semibold text-red-700">
              <Flag className="size-3" aria-hidden="true" /> {r.reports > 1 ? `${r.reports} reports` : "Reported"}
            </span>
            <span className="text-[var(--muted)]">
              {r.target_type} · {r.reasons.map((x) => REASON[x] ?? x).join(", ")} · {TIME.format(new Date(r.first_at))}
            </span>
            {r.hidden ? <span className="text-[13px] text-[var(--muted)]">(hidden)</span> : null}
          </p>
          {r.preview ? (
            <div className="mt-2 rounded-lg bg-black/[0.03] p-2.5">
              <p className="text-[13px] font-semibold">{r.preview.author.name}</p>
              {r.preview.title ? <p className="font-semibold">{r.preview.title}</p> : null}
              {r.preview.body ? <p className="line-clamp-4 whitespace-pre-wrap text-[var(--text-soft)]">{r.preview.body}</p> : null}
            </div>
          ) : null}
          {r.note ? <p className="mt-2 text-[var(--text-soft)]">“{r.note}”</p> : null}
          {base && r.post_id ? (
            <a href={`${base}/p/${r.post_id}`} className="mt-1 inline-block text-[13px] underline underline-offset-2">
              Open the post
            </a>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={small} onClick={() => run(() => modResolveReportAction(sub, r.report_id, "resolved"), "Marked resolved.")}>
              <Check className="size-4" aria-hidden="true" /> Resolve
            </button>
            <button type="button" disabled={busy} className={small} onClick={() => run(() => modResolveReportAction(sub, r.report_id, "dismissed"), "Dismissed.")}>
              <X className="size-4" aria-hidden="true" /> Dismiss
            </button>
            {r.target_type !== "member" && !r.hidden ? (
              <button type="button" disabled={busy} className={small} onClick={() => run(() => modHideAction(sub, { type: r.target_type as "post" | "comment", id: r.target_id }, true), "Hidden from members.")}>
                <EyeOff className="size-4" aria-hidden="true" /> Hide
              </button>
            ) : null}
            {r.target_type !== "member" ? (
              <button
                type="button"
                disabled={busy}
                className={`${small} text-[var(--danger)]`}
                onClick={() =>
                  confirm(`Delete this ${r.target_type} for everyone?`) &&
                  run(async () => {
                    const d = r.target_type === "post" ? await modDeletePostAction(sub, r.target_id) : await modDeleteCommentAction(sub, r.target_id);
                    if (d.error) return d;
                    return modResolveReportAction(sub, r.report_id, "resolved");
                  }, "Deleted.")
                }
              >
                <Trash2 className="size-4" aria-hidden="true" /> Delete
              </button>
            ) : null}
          </div>
        </article>
      ))}
    </>
  );
}

const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Posts and join requests waiting for a moderator, at the top of the feed. */
export function ModQueue({ sub, queue, color, reports = [], base }: { sub: string; queue: ModeratorQueue; color: string; /** Open reports (Phase 2). */ reports?: ModReport[]; /** The community's address, for "Open the post". */ base?: string }) {
  const { busy, run } = useRun();
  const n = queue.posts.length + queue.requests.length + reports.length;
  if (!n) return null;
  const buttons = (approve: () => void, decline: () => void, what: string) => (
    <div className="mt-3 flex gap-2">
      <button type="button" disabled={busy} onClick={approve} aria-label={`Approve ${what}`} className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" style={{ backgroundColor: color }}>
        <Check className="size-4" /> Approve
      </button>
      <button type="button" disabled={busy} onClick={decline} aria-label={`Decline ${what}`} className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm text-[var(--muted)] ring-1 ring-black/10 hover:bg-black/[0.03] disabled:opacity-50">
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
        {reports.length ? <ModReports sub={sub} reports={reports} base={base} /> : null}
        {queue.requests.map((r) => (
          <article key={r.id} data-mod-request className="rounded-xl bg-white p-3 text-sm shadow-xs ring-1 ring-black/5">
            <p><span className="font-semibold">{r.author.name}</span> <span className="text-[var(--muted)]">asked to join · {TIME.format(new Date(r.created_at))}</span></p>
            {r.questions.length ? (
              <dl className="mt-2 space-y-1">
                {r.questions.map((q, i) => (
                  <div key={i}><dt className="text-[13px] text-[var(--muted)]">{q}</dt><dd className="whitespace-pre-wrap">{r.answers[i] ?? ""}</dd></div>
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
            <p><span className="font-semibold">{q.author.name}</span> <span className="text-[var(--muted)]">in # {q.channel} · {TIME.format(new Date(q.created_at))}</span></p>
            {q.title ? <h3 className="mt-1.5 font-semibold">{q.title}</h3> : null}
            <p className="mt-1 line-clamp-6 whitespace-pre-wrap text-[var(--text-soft)]">{q.body}</p>
            {q.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- a member's upload
              <img src={q.image_url} alt="" loading="lazy" className="mt-2 max-h-52 rounded-lg object-cover" />
            ) : null}
            {buttons(
              () => run(() => modDecidePostAction(sub, q.id, true), "Approved. It's in the feed now."),
              () => confirm("Decline this post? It's deleted, and they can post again.") && run(() => modDecidePostAction(sub, q.id, false), "Declined."),
              `${q.author.name}'s post`,
            )}
          </article>
        ))}
      </div>
    </details>
  );
}
