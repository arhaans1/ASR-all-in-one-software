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
  /** Students can attach up to 3 files (PDF, Word, Excel, PowerPoint or images, 10 MB each) with their answer. */
  files: z.boolean().default(false),
});
export type Assignment = z.infer<typeof assignmentSchema>;

export type AssignmentStatus = "submitted" | "approved" | "changes";
export const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  submitted: "Waiting for review",
  approved: "Approved",
  changes: "Needs changes",
};

/** Files on an answer: at most 3, 10 MB each (docs/COURSES.md "Assignments"). */
export const ASSIGNMENT_MAX_FILES = 3;
export const ASSIGNMENT_FILE_MAX_BYTES = 10 * 1024 * 1024;
/**
 * What the file picker offers; the server checks the bytes (images are stored as WebP). HEIC isn't listed, so iPhones
 * hand over a JPEG (the server can't read every HEIC photo).
 */
export const ASSIGNMENT_FILE_ACCEPT = ".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.gif,application/pdf,image/jpeg,image/png,image/webp,image/gif";

/** A file attached to an answer, as stored (`assignment_submissions.files`). */
export type AssignmentFile = { path: string; name: string; size: number; type: string };

/** "2.4 MB" / "830 KB". */
export function fileSizeLabel(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The assignment as a student sees it, with their answer and the team's review. */
export type StudentAssignment = {
  prompt: string;
  required: boolean;
  /** Whether files can be attached (old rows: false). */
  files?: boolean;
  submission: { answer: string; files?: AssignmentFile[]; status: AssignmentStatus; feedback: string | null; submitted_at: string; reviewed_at: string | null } | null;
};

/** A lesson's saved assignment, or null when it has none (or it doesn't fit the shape any more). */
export function storedAssignment(value: unknown): Assignment | null {
  if (!value) return null;
  const parsed = assignmentSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
