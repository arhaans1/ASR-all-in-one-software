"use client";

import type { NameBadge, StudentLessonComment } from "@asr/core";
import { MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addLessonCommentAction, deleteLessonCommentAction } from "../../actions";
import type { LevelLook } from "@asr/core/level-badges";
import { MemberLevel } from "../../_ui/level-badge";
import { NameBadges } from "../../_ui/member-badges";
import { LinkedText } from "@/components/linked-text";

const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** Comments under a lesson in the student portal: post, reply to a comment, delete your own. */
export function LessonComments({ subAccountId, courseId, lessonId, comments, color, teamBadge = "Team", levels, looks, earned }: { subAccountId: string; courseId: string; lessonId: string; comments: StudentLessonComment[]; color: string; /** What the business calls one of its team (Branding). */ teamBadge?: string; /** Commenters' levels, for the badge beside their names. */ levels: Record<string, number>; looks: LevelLook[]; /** Commenters' earned badges, still being read. */ earned: Promise<Record<string, NameBadge[]>> }) {
  const [replyTo, setReplyTo] = useState<string | null>(null);
  return (
    <section className="space-y-4 rounded-2xl bg-white p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" aria-labelledby={`comments-${lessonId}`}>
      <h2 id={`comments-${lessonId}`} className="flex items-center gap-2 text-lg font-semibold">
        <MessageCircle className="size-5" style={{ color: "var(--primary-ink)" }} /> Questions and comments
      </h2>
      <CommentBox subAccountId={subAccountId} courseId={courseId} lessonId={lessonId} parentId={null} color={color} placeholder="Ask a question or share what you learned…" />
      {comments.length === 0 ? <p className="text-sm text-[var(--muted)]">No comments yet. Be the first!</p> : null}
      <ul className="space-y-5">
        {comments.map((c) => (
          <li key={c.id} className="space-y-3">
            <Comment subAccountId={subAccountId} courseId={courseId} comment={c} color={color} teamBadge={teamBadge} levels={levels} looks={looks} earned={earned} onReply={() => setReplyTo(replyTo === c.id ? null : c.id)} />
            {c.replies.length || replyTo === c.id ? (
              <div className="ml-4 space-y-3 border-l-2 border-black/5 pl-4">
                {c.replies.map((r) => <Comment key={r.id} subAccountId={subAccountId} courseId={courseId} comment={r} color={color} teamBadge={teamBadge} levels={levels} looks={looks} earned={earned} />)}
                {replyTo === c.id ? (
                  <CommentBox subAccountId={subAccountId} courseId={courseId} lessonId={lessonId} parentId={c.id} color={color} placeholder={`Reply to ${c.author.name}…`} autoFocus onDone={() => setReplyTo(null)} />
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Comment({ subAccountId, courseId, comment, color, teamBadge, levels, looks, earned, onReply }: { subAccountId: string; courseId: string; comment: Omit<StudentLessonComment, "replies">; color: string; teamBadge: string; levels: Record<string, number>; looks: LevelLook[]; earned: Promise<Record<string, NameBadge[]>>; onReply?: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className={pending ? "opacity-50" : undefined}>
      <p className="text-[13px] text-[var(--muted)]">
        <span className="font-semibold text-[var(--text-soft)]">{comment.author.name}</span>
        {comment.author.contact_id ? <MemberLevel level={levels[comment.author.contact_id]} looks={looks} className="ml-1.5 align-middle" /> : null}
        <NameBadges all={earned} id={comment.author.contact_id} className="ml-1 align-middle" />
        {comment.author.team ? <span className="ml-1.5 rounded-full px-1.5 py-0.5 text-[13px] font-semibold text-white" style={{ backgroundColor: color }}>{teamBadge}</span> : null}
        {" · "}{TIME.format(new Date(comment.created_at))}
      </p>
      <LinkedText text={comment.body} className="mt-1 text-[15px] whitespace-pre-wrap break-words text-[var(--text-soft)]" />
      <div data-tap-row className="mt-1 flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] font-medium text-[var(--muted)]">
        {onReply ? <button type="button" onClick={onReply} aria-label={`Reply to ${comment.author.name}`} className="hover:text-black">Reply</button> : null}
        {comment.mine ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => confirm("Delete your comment?") && start(async () => { await deleteLessonCommentAction(subAccountId, courseId, comment.id); router.refresh(); })}
            className="hover:text-[var(--danger)]"
          >
            Delete
          </button>
        ) : null}
      </div>
    </div>
  );
}

function CommentBox({ subAccountId, courseId, lessonId, parentId, color, placeholder, autoFocus, onDone }: { subAccountId: string; courseId: string; lessonId: string; parentId: string | null; color: string; placeholder: string; autoFocus?: boolean; onDone?: () => void }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!body.trim()) return;
        start(async () => {
          setError(null);
          const r = await addLessonCommentAction(subAccountId, courseId, lessonId, parentId, body);
          if ("error" in r) return void setError(r.error);
          setBody("");
          onDone?.();
          router.refresh();
        });
      }}
      className="space-y-2"
    >
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={parentId ? 2 : 3}
        maxLength={2000}
        placeholder={placeholder}
        aria-label={parentId ? "Your reply" : "Your comment"}
        autoFocus={autoFocus}
        className="w-full rounded-xl border border-black/10 px-3 py-2 text-base outline-none focus:border-black/30"
      />
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      <button type="submit" disabled={pending || !body.trim()} className="h-11 rounded-xl px-5 text-sm font-semibold text-white disabled:opacity-50" style={{ backgroundColor: color }}>
        {pending ? "Posting…" : parentId ? "Reply" : "Post"}
      </button>
    </form>
  );
}
