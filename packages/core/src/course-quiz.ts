import { z } from "zod";

/**
 * Lesson quizzes (docs/COURSES.md "Quizzes"). Browser-safe: the lesson editor builds them. Correct answers stay on the
 * server: students get the questions from app.student_lesson and submit to app.student_submit_quiz, which grades.
 */
export const QUIZ_MAX_QUESTIONS = 30;
export const QUIZ_MAX_OPTIONS = 8;

export const quizQuestionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9]{1,16}$/),
    prompt: z.string().trim().min(1, "Write each question").max(500, "Keep questions under 500 characters"),
    options: z.array(z.string().trim().min(1, "Fill in every answer").max(200)).min(2, "Give each question at least 2 answers").max(QUIZ_MAX_OPTIONS),
    /** Indexes of the right answers; more than one makes it a "pick all that apply" question. */
    correct: z.array(z.number().int().min(0)).min(1, "Mark the right answer for each question"),
  })
  .refine((q) => q.correct.every((i) => i < q.options.length), { message: "Mark the right answer for each question" });

export const quizSchema = z.object({
  questions: z.array(quizQuestionSchema).min(1, "Add a question").max(QUIZ_MAX_QUESTIONS, `Up to ${QUIZ_MAX_QUESTIONS} questions`),
  passPercent: z.coerce.number().int().min(0).max(100).default(70),
  /** The lesson is completed by passing the quiz, not by "Mark as complete". */
  required: z.boolean().default(false),
});
export type Quiz = z.infer<typeof quizSchema>;
export type QuizQuestion = z.infer<typeof quizQuestionSchema>;

/** A short id for a new question. */
export const newQuestionId = () => Math.random().toString(36).slice(2, 10);

/** The quiz as students see it (no answers). */
export type StudentQuiz = {
  questions: { id: string; prompt: string; options: string[]; multi: boolean }[];
  pass_percent: number;
  required: boolean;
  attempts: number;
  best: { score: number; passed: boolean } | null;
};
export type QuizResult = { score: number; passed: boolean; pass_percent: number; wrong: string[] };

/** A lesson's saved quiz, or null when it has none (or it doesn't fit the shape any more). */
export function storedQuiz(value: unknown): Quiz | null {
  if (!value) return null;
  const parsed = quizSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
