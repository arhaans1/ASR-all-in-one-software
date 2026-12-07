import type { DocCommentThread } from "@asr/core";

/** Doc comment threads as sent to the browser (dates as ISO strings). */
export type DocCommentView = Omit<DocCommentThread, "createdAt" | "editedAt" | "resolvedAt" | "replies"> & {
  createdAt: string;
  editedAt: string | null;
  resolvedAt: string | null;
  replies: (Omit<DocCommentThread["replies"][number], "createdAt" | "editedAt"> & { createdAt: string; editedAt: string | null })[];
};
export type DocCommentsState = { threads: DocCommentView[]; revision: number; allowComments: boolean };

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function commentsView(threads: DocCommentThread[]): DocCommentView[] {
  return threads.map((t) => ({
    ...t,
    createdAt: t.createdAt.toISOString(),
    editedAt: iso(t.editedAt),
    resolvedAt: iso(t.resolvedAt),
    replies: t.replies.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), editedAt: iso(r.editedAt) })),
  }));
}
