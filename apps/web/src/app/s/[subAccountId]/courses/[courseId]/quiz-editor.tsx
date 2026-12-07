"use client";

import { newQuestionId, QUIZ_MAX_OPTIONS, QUIZ_MAX_QUESTIONS, type Quiz, type QuizQuestion } from "@asr/core/course-quiz";
import { ArrowDown, ArrowUp, ListChecks, Loader2, Plus, Sparkles, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { DataResult } from "@/lib/actions";
import { Button, Input, Label } from "@/components/ui";

const blankQuestion = (): QuizQuestion => ({ id: newQuestionId(), prompt: "", options: ["", ""], correct: [0] });

/** The lesson's quiz: questions with 2–8 answers, the right one(s) ticked, a pass mark, and "required to complete". */
export function QuizEditor({
  quiz,
  onChange,
  canEdit,
  generate,
}: {
  quiz: Quiz | null;
  onChange: (q: Quiz | null) => void;
  canEdit: boolean;
  /** "Write questions with AI": 5 questions from the lesson's title and notes, added for the person to check. */
  generate?: (existing: string[]) => Promise<DataResult<QuizQuestion[]>>;
}) {
  const [writing, setWriting] = useState(false);
  const aiButton =
    canEdit && generate && (!quiz || quiz.questions.length < QUIZ_MAX_QUESTIONS) ? (
      <Button
        variant="secondary"
        size="sm"
        disabled={writing}
        onClick={async () => {
          setWriting(true);
          const existing = (quiz?.questions ?? []).map((q) => q.prompt).filter(Boolean);
          const r = await generate(existing);
          setWriting(false);
          if (!r.ok) return void toast.error(r.error);
          // A quiz that only has the blank starter question is replaced; otherwise the new questions are added.
          const kept = (quiz?.questions ?? []).filter((q) => q.prompt.trim() || q.options.some((o) => o.trim()));
          onChange({ questions: [...kept, ...r.data].slice(0, QUIZ_MAX_QUESTIONS), passPercent: quiz?.passPercent ?? 70, required: quiz?.required ?? false });
          toast.success(`${r.data.length} questions added. Check them before saving.`);
        }}
      >
        {writing ? <Loader2 className="animate-spin" /> : <Sparkles />} {writing ? "Writing…" : "Write questions with AI"}
      </Button>
    ) : null;
  if (!quiz) {
    return canEdit ? (
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => onChange({ questions: [blankQuestion()], passPercent: 70, required: false })}>
          <ListChecks /> Add a quiz
        </Button>
        {aiButton}
      </div>
    ) : (
      <p className="text-sm text-muted">No quiz.</p>
    );
  }
  const setQ = (i: number, q: Partial<QuizQuestion>) => onChange({ ...quiz, questions: quiz.questions.map((x, j) => (j === i ? { ...x, ...q } : x)) });
  const move = (i: number, d: -1 | 1) => {
    const qs = [...quiz.questions];
    [qs[i], qs[i + d]] = [qs[i + d]!, qs[i]!];
    onChange({ ...quiz, questions: qs });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <Label htmlFor="qp">Pass mark (%)</Label>
          <Input id="qp" type="number" min={0} max={100} value={quiz.passPercent} disabled={!canEdit} className="w-24" onChange={(e) => onChange({ ...quiz, passPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-ink">
          <input type="checkbox" checked={quiz.required} disabled={!canEdit} onChange={(e) => onChange({ ...quiz, required: e.target.checked })} className="size-4 accent-[var(--brand)]" />
          Students must pass to complete the lesson
        </label>
      </div>
      {quiz.questions.map((q, i) => (
        <div key={q.id} className="space-y-2 rounded-xl border border-line p-3">
          <div className="flex items-center gap-1">
            <span className="text-xs font-medium text-muted">Question {i + 1}</span>
            {canEdit ? (
              <span className="ml-auto flex">
                <IconButton label="Move question up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></IconButton>
                <IconButton label="Move question down" disabled={i === quiz.questions.length - 1} onClick={() => move(i, 1)}><ArrowDown /></IconButton>
                <IconButton label="Delete question" onClick={() => onChange(quiz.questions.length > 1 ? { ...quiz, questions: quiz.questions.filter((_, j) => j !== i) } : null)}><Trash2 /></IconButton>
              </span>
            ) : null}
          </div>
          <Input value={q.prompt} disabled={!canEdit} aria-label={`Question ${i + 1}`} placeholder="What's the first step?" maxLength={500} onChange={(e) => setQ(i, { prompt: e.target.value })} />
          <div className="space-y-1.5">
            {q.options.map((o, oi) => (
              <div key={oi} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`Answer ${oi + 1} is right`}
                  title="Right answer"
                  checked={q.correct.includes(oi)}
                  disabled={!canEdit}
                  onChange={(e) => setQ(i, { correct: e.target.checked ? [...q.correct, oi].sort() : q.correct.filter((c) => c !== oi) })}
                  className="size-4 accent-[var(--brand)]"
                />
                <Input value={o} disabled={!canEdit} aria-label={`Answer ${oi + 1}`} placeholder={`Answer ${oi + 1}`} maxLength={200} className="h-8" onChange={(e) => setQ(i, { options: q.options.map((x, j) => (j === oi ? e.target.value : x)) })} />
                {canEdit && q.options.length > 2 ? (
                  <IconButton
                    label="Remove answer"
                    onClick={() => setQ(i, { options: q.options.filter((_, j) => j !== oi), correct: q.correct.filter((c) => c !== oi).map((c) => (c > oi ? c - 1 : c)) })}
                  >
                    <X />
                  </IconButton>
                ) : null}
              </div>
            ))}
            {canEdit && q.options.length < QUIZ_MAX_OPTIONS ? (
              <button type="button" className="text-xs text-brand hover:underline" onClick={() => setQ(i, { options: [...q.options, ""] })}>
                <Plus className="inline size-3" /> Add answer
              </button>
            ) : null}
          </div>
          <p className="text-xs text-muted">Tick the right answer. Tick more than one for &quot;pick all that apply&quot;.</p>
        </div>
      ))}
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          {quiz.questions.length < QUIZ_MAX_QUESTIONS ? (
            <Button variant="secondary" size="sm" onClick={() => onChange({ ...quiz, questions: [...quiz.questions, blankQuestion()] })}>
              <Plus /> Add question
            </Button>
          ) : null}
          {aiButton}
          <Button variant="ghost" size="sm" className="text-danger" onClick={() => confirm("Remove the quiz from this lesson?") && onChange(null)}>
            <Trash2 /> Remove quiz
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">
      {children}
    </button>
  );
}
