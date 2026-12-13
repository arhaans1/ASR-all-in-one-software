"use client";

import { ASSIGNMENT_ANSWER_MAX, ASSIGNMENT_STATUS_LABELS, type StudentAssignment } from "@asr/core/course-assignment";
import { ClipboardPen } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { submitAssignmentAction } from "../../actions";

const STATUS_STYLE = { submitted: "bg-black/5 text-black/70", approved: "bg-green-100 text-green-800", changes: "bg-amber-100 text-amber-900" } as const;

/** The lesson's assignment for a student: the task, their answer and the team's review. */
export function AssignmentCard({ subAccountId, courseId, lessonId, assignment, color, team = "team" }: { subAccountId: string; courseId: string; lessonId: string; assignment: StudentAssignment; color: string; /** What the business calls its team, in a sentence (Branding). */ team?: string }) {
  const router = useRouter();
  const sub = assignment.submission;
  const canWrite = !sub || sub.status === "changes";
  const [answer, setAnswer] = useState(sub?.answer ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = `assignment-${lessonId}`;

  return (
    <section className="space-y-3 rounded-2xl border border-black/10 p-5" aria-labelledby={id}>
      <div className="flex flex-wrap items-center gap-2">
        <ClipboardPen className="size-5" style={{ color }} />
        <h2 id={id} className="text-lg font-semibold">Assignment</h2>
        {sub ? <span className={`ml-auto rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[sub.status]}`}>{ASSIGNMENT_STATUS_LABELS[sub.status]}</span> : null}
      </div>
      <p className="text-[15px] whitespace-pre-wrap text-black/80">{assignment.prompt}</p>
      {assignment.required && sub?.status !== "approved" ? <p className="text-sm text-black/60">Your answer needs to be approved to complete this lesson.</p> : null}
      {sub?.feedback ? (
        <div className="rounded-xl bg-black/[0.03] p-3 text-sm">
          <p className="font-medium">{sub.status === "submitted" ? "Last feedback" : `Feedback from the ${team}`}</p>
          <p className="mt-1 whitespace-pre-wrap text-black/75">{sub.feedback}</p>
        </div>
      ) : null}
      {canWrite ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            start(async () => {
              const r = await submitAssignmentAction(subAccountId, courseId, lessonId, answer);
              if ("error" in r) setError(r.error);
              else router.refresh();
            });
          }}
        >
          <label htmlFor={`${id}-answer`} className="text-sm font-medium">Your answer</label>
          <textarea
            id={`${id}-answer`}
            rows={6}
            maxLength={ASSIGNMENT_ANSWER_MAX}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            className="w-full rounded-xl border border-black/15 px-3 py-2 text-[15px] focus:ring-2 focus:outline-none"
          />
          {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
          <button type="submit" disabled={pending || !answer.trim()} className="rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50" style={{ backgroundColor: color }}>
            {pending ? "Handing in…" : sub ? "Hand in again" : "Hand in"}
          </button>
        </form>
      ) : (
        <div className="space-y-1">
          <p className="text-sm font-medium">Your answer</p>
          <p className="rounded-xl border border-black/10 p-3 text-[15px] whitespace-pre-wrap text-black/80">{sub!.answer}</p>
          {sub!.status === "submitted" ? <p className="text-sm text-black/55">Waiting for the {team} to review it.</p> : null}
        </div>
      )}
    </section>
  );
}
