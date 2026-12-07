import { z } from "zod";
import type { AiClient } from "./ai";
import { newQuestionId, QUIZ_MAX_OPTIONS, quizQuestionSchema, type QuizQuestion } from "./course-quiz";
import { UserFacingError } from "./errors";

/**
 * "Write questions with AI" in the lesson editor (docs/COURSES.md "Quizzes"): the account's own AI writes multiple-choice
 * questions from the lesson's title and notes. They're added to the quiz for the person to check before saving.
 */

const answerSchema = z.object({
  questions: z.array(z.object({ prompt: z.string(), options: z.array(z.string()), correct: z.array(z.number().int()) })),
});

/** The instructions the model gets (exported for tests). */
export function quizAiPrompt(input: { title: string; notes: string; count: number; existing: string[] }) {
  const system = `You write quiz questions for an online course lesson, to check that students understood it. Usually for learners in India.

Rules:
- ${input.count} multiple-choice questions, each with 3 or 4 short answers (at most ${QUIZ_MAX_OPTIONS}). "correct" holds the 0-based indexes of the right answers: usually one; several only for clear "pick all that apply" questions (say so in the question).
- Ask about what the lesson teaches, using only the lesson's own content. No trick questions, no "all of the above" / "none of the above".
- Wrong answers should be believable. Mix where the right answer sits.
- Questions under 200 characters, answers under 100. Write in the language of the lesson.`;
  const prompt = `Lesson: ${input.title.trim().slice(0, 200)}\n\nLesson notes:\n${input.notes.trim().slice(0, 12_000) || "(no notes: use the title)"}${
    input.existing.length ? `\n\nThe quiz already asks (don't repeat these):\n${input.existing.map((q) => `- ${q}`).join("\n")}` : ""
  }`;
  return { system, prompt };
}

/** Writes questions and checks each like the quiz editor does; ones that don't fit are dropped. */
export async function writeQuizQuestions(ai: AiClient, input: { title: string; notes: string; count?: number; existing?: string[] }) {
  if (!input.title.trim() && !input.notes.trim()) throw new UserFacingError("Give the lesson a title or notes first.");
  const count = Math.max(1, Math.min(10, input.count ?? 5));
  const { system, prompt } = quizAiPrompt({ title: input.title, notes: input.notes, count, existing: (input.existing ?? []).slice(0, 30) });
  const r = await ai.generate({ system, prompt, schema: answerSchema, name: "quiz" });
  const questions: QuizQuestion[] = [];
  for (const q of r.data.questions.slice(0, count)) {
    // Blank answers are dropped; the right-answer indexes move with the answers that stay.
    const kept = q.options
      .map((o, i) => ({ text: o.trim().slice(0, 200), i }))
      .filter((o) => o.text)
      .slice(0, QUIZ_MAX_OPTIONS);
    const options = kept.map((o) => o.text);
    const correct = [...new Set(q.correct.map((c) => kept.findIndex((o) => o.i === c)))].sort((a, b) => a - b);
    const parsed = correct.includes(-1) ? null : quizQuestionSchema.safeParse({ id: newQuestionId(), prompt: q.prompt.trim().slice(0, 500), options, correct });
    if (!parsed) continue;
    if (parsed.success) questions.push(parsed.data);
  }
  if (!questions.length) throw new UserFacingError("The AI's questions didn't fit the quiz. Try again, or add more lesson notes.");
  return { questions, usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens } };
}
