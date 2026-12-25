"use client";

import type { QuizResult, StudentQuiz } from "@asr/core/course-quiz";
import { CheckCircle2, ListChecks, RotateCcw, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { submitQuizAction } from "../../actions";

/** The lesson's quiz for a student. Graded on the server; shows which questions were wrong, never the answers. */
export function QuizCard({ subAccountId, courseId, lessonId, quiz, color }: { subAccountId: string; courseId: string; lessonId: string; quiz: StudentQuiz; color: string }) {
  const router = useRouter();
  const [answers, setAnswers] = useState<Record<string, number[]>>({});
  const [result, setResult] = useState<QuizResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const unanswered = quiz.questions.filter((q) => !answers[q.id]?.length).length;
  const wrong = new Set(result?.wrong ?? []);

  const pick = (qid: string, i: number, multi: boolean) =>
    setAnswers((a) => {
      const cur = a[qid] ?? [];
      return { ...a, [qid]: multi ? (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]) : [i] };
    });

  return (
    <section className="space-y-4 rounded-2xl border border-black/10 p-5" aria-labelledby={`quiz-${lessonId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <ListChecks className="size-5" style={{ color: "var(--primary-ink)" }} />
        <h2 id={`quiz-${lessonId}`} className="text-lg font-semibold">Quiz</h2>
        <p className="ml-auto text-sm text-[var(--muted)]">
          Pass mark {quiz.pass_percent}%{quiz.best ? ` · Your best: ${quiz.best.score}%${quiz.best.passed ? " ✓" : ""}` : ""}
        </p>
      </div>
      {quiz.required && !quiz.best?.passed ? <p className="text-sm text-[var(--muted)]">Pass this quiz to complete the lesson.</p> : null}
      <ol className="space-y-4">
        {quiz.questions.map((q, qi) => (
          <li key={q.id}>
            <fieldset disabled={pending || Boolean(result)}>
              <legend className="mb-2 flex items-start gap-2 text-[15px] font-medium">
                {result ? (wrong.has(q.id) ? <XCircle className="mt-0.5 size-4 shrink-0 text-[var(--danger)]" aria-label="Wrong" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--success)]" aria-label="Right" />) : null}
                <span>
                  {qi + 1}. {q.prompt}
                  {q.multi ? <span className="ml-1 text-[13px] font-normal text-[var(--muted)]">(pick all that apply)</span> : null}
                </span>
              </legend>
              <div className="space-y-1.5">
                {q.options.map((o, oi) => {
                  const on = answers[q.id]?.includes(oi) ?? false;
                  return (
                    <label key={oi} className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-sm ${on ? "border-black/30 bg-black/[0.03]" : "border-black/10"}`}>
                      <input type={q.multi ? "checkbox" : "radio"} name={`q-${q.id}`} checked={on} onChange={() => pick(q.id, oi, q.multi)} className="size-4" style={{ accentColor: color }} />
                      {o}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      {result ? (
        <div role="status" className={`rounded-xl p-4 text-sm ${result.passed ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-900"}`}>
          <p className="font-semibold">
            {result.passed ? `You passed with ${result.score}%! ` : `You got ${result.score}%. You need ${result.pass_percent}% to pass. `}
            {result.passed ? "The lesson is marked complete." : wrong.size ? `${wrong.size} ${wrong.size === 1 ? "answer was" : "answers were"} wrong.` : ""}
          </p>
          {!result.passed ? (
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setAnswers((a) => Object.fromEntries(Object.entries(a).filter(([k]) => !wrong.has(k))));
              }}
              className="mt-2 inline-flex items-center gap-1.5 font-medium underline"
            >
              <RotateCcw className="size-4" /> Try again
            </button>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          disabled={pending || unanswered > 0}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await submitQuizAction(subAccountId, courseId, lessonId, answers);
              if ("error" in r) return void setError(r.error);
              setResult(r.result);
              router.refresh();
            })
          }
          className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          style={{ backgroundColor: color }}
        >
          {pending ? "Checking…" : unanswered > 0 ? `Answer all questions (${unanswered} left)` : "Check my answers"}
        </button>
      )}
    </section>
  );
}
