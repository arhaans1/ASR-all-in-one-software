import { z } from "zod";

/**
 * Lesson assignments (docs/COURSES.md "Assignments"). Browser-safe: the lesson editor and the portal use it. Students
 * hand in a written answer through app.student_submit_assignment; the team approves it or asks for changes.
 */
export const ASSIGNMENT_ANSWER_MAX = 10_000;
export const ASSIGNMENT_FEEDBACK_MAX = 5_000;

export const assignmentSchema = z.object({
  prompt: z.string().trim().min(1, "Write what students should do").max(2000, "Keep the assignment under 2,000 characters"),
  /** The lesson is completed when the team approves the answer, not by "Mark as complete". */
  required: z.boolean().default(false),
});
export type Assignment = z.infer<typeof assignmentSchema>;

export type AssignmentStatus = "submitted" | "approved" | "changes";
export const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  submitted: "Waiting for review",
  approved: "Approved",
  changes: "Needs changes",
};

/** The assignment as a student sees it, with their answer and the team's review. */
export type StudentAssignment = {
  prompt: string;
  required: boolean;
  submission: { answer: string; status: AssignmentStatus; feedback: string | null; submitted_at: string; reviewed_at: string | null } | null;
};

/** A lesson's saved assignment, or null when it has none (or it doesn't fit the shape any more). */
export function storedAssignment(value: unknown): Assignment | null {
  if (!value) return null;
  const parsed = assignmentSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
