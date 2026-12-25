"use client";

import { ASSIGNMENT_ANSWER_MAX, ASSIGNMENT_FILE_ACCEPT, ASSIGNMENT_FILE_MAX_BYTES, ASSIGNMENT_MAX_FILES, ASSIGNMENT_STATUS_LABELS, fileSizeLabel, type AssignmentFile, type StudentAssignment } from "@asr/core/course-assignment";
import { ClipboardPen, FileText, Paperclip, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { startAssignmentUploadAction, submitAssignmentAction } from "../../actions";

const STATUS_STYLE = { submitted: "bg-black/5 text-[var(--text-soft)]", approved: "bg-green-100 text-green-800", changes: "bg-amber-100 text-amber-900" } as const;

/** The lesson's assignment for a student: the task, their answer (and files) and the team's review. */
export function AssignmentCard({
  subAccountId,
  courseId,
  lessonId,
  assignment,
  color,
  team = "team",
  base,
  preview = false,
}: {
  subAccountId: string;
  courseId: string;
  lessonId: string;
  assignment: StudentAssignment;
  color: string;
  /** What the business calls its team, in a sentence (Branding). */
  team?: string;
  /** The portal's address (portalBase), for download links. */
  base: string;
  /** A team member's "Preview as member": files are listed but not opened. */
  preview?: boolean;
}) {
  const router = useRouter();
  const sub = assignment.submission;
  const filesOn = !!assignment.files;
  const canWrite = !sub || sub.status === "changes";
  const [answer, setAnswer] = useState(sub?.answer ?? "");
  // Only when the lesson still takes files; otherwise a hand-in drops them.
  const [kept, setKept] = useState<AssignmentFile[]>(filesOn ? (sub?.files ?? []) : []);
  const [picked, setPicked] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const id = `assignment-${lessonId}`;
  const room = ASSIGNMENT_MAX_FILES - kept.length - picked.length;
  const fileHref = (f: AssignmentFile) => `${base}/assignment-file?lesson=${lessonId}&path=${encodeURIComponent(f.path)}`;

  function pick(list: FileList | null) {
    setError(null);
    const chosen = Array.from(list ?? []);
    if (input.current) input.current.value = "";
    if (!chosen.length) return;
    if (chosen.length > room) return setError(`You can attach ${ASSIGNMENT_MAX_FILES} files in all.`);
    const big = chosen.find((f) => f.size > ASSIGNMENT_FILE_MAX_BYTES);
    if (big) return setError(`"${big.name}" is over 10 MB. Files can be up to 10 MB each.`);
    setPicked([...picked, ...chosen]);
  }

  function handIn() {
    setError(null);
    start(async () => {
      let uploaded: { path: string; name: string }[] = [];
      if (picked.length) {
        setStatus("Uploading files…");
        const started = await startAssignmentUploadAction(subAccountId, lessonId, picked.map((f) => ({ name: f.name, size: f.size })));
        if ("error" in started) {
          setStatus(null);
          return setError(started.error);
        }
        try {
          uploaded = await Promise.all(
            started.uploads.map(async (u, i) => {
              const file = picked[i]!;
              const res = await fetch(u.url, { method: "PUT", headers: { "content-type": u.contentType, "x-upsert": "false" }, body: file });
              if (!res.ok) throw new Error(String(res.status));
              return { path: u.path, name: file.name };
            }),
          );
        } catch {
          setStatus(null);
          return setError("A file couldn't be uploaded. Check your connection and try again.");
        }
      }
      setStatus(picked.length ? "Checking files…" : null);
      const r = await submitAssignmentAction(subAccountId, courseId, lessonId, { answer, keep: kept.map((f) => f.path), uploaded });
      setStatus(null);
      if ("error" in r) return setError(r.error);
      setPicked([]);
      router.refresh();
    });
  }

  const fileRow = (name: string, size: number, href: string | null, onRemove?: () => void) => (
    <li key={`${name}-${href ?? size}`} className="flex items-center gap-2 rounded-xl border border-black/10 px-3 py-2 text-sm">
      <FileText className="size-4 shrink-0 text-[var(--muted)]" />
      {href ? (
        <a href={href} className="min-w-0 flex-1 truncate font-medium underline-offset-2 hover:underline" style={{ color: "var(--primary-ink)" }} target="_blank" rel="noopener noreferrer">{name}</a>
      ) : (
        <span className="min-w-0 flex-1 truncate">{name}</span>
      )}
      <span className="shrink-0 text-[13px] text-[var(--muted)]">{fileSizeLabel(size)}</span>
      {onRemove ? (
        <button type="button" onClick={onRemove} disabled={pending} className="shrink-0 rounded-full p-1 text-[var(--muted)] hover:bg-black/5 hover:text-black" aria-label={`Remove ${name}`}>
          <X className="size-4" />
        </button>
      ) : null}
    </li>
  );

  return (
    <section className="space-y-3 rounded-2xl border border-black/10 p-5" aria-labelledby={id} data-testid="assignment-card">
      <div className="flex flex-wrap items-center gap-2">
        <ClipboardPen className="size-5" style={{ color: "var(--primary-ink)" }} />
        <h2 id={id} className="text-lg font-semibold">Assignment</h2>
        {sub ? <span className={`ml-auto rounded-full px-2.5 py-0.5 text-[13px] font-medium ${STATUS_STYLE[sub.status]}`}>{ASSIGNMENT_STATUS_LABELS[sub.status]}</span> : null}
      </div>
      <p className="text-[15px] whitespace-pre-wrap text-[var(--text-soft)]">{assignment.prompt}</p>
      {assignment.required && sub?.status !== "approved" ? <p className="text-sm text-[var(--muted)]">Your answer needs to be approved to complete this lesson.</p> : null}
      {sub?.feedback ? (
        <div className="rounded-xl bg-black/[0.03] p-3 text-sm">
          <p className="font-medium">{sub.status === "submitted" ? "Last feedback" : `Feedback from the ${team}`}</p>
          <p className="mt-1 whitespace-pre-wrap text-[var(--text-soft)]">{sub.feedback}</p>
        </div>
      ) : null}
      {canWrite ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            handIn();
          }}
        >
          <label htmlFor={`${id}-answer`} className="text-sm font-medium">Your answer{filesOn ? <span className="font-normal text-[var(--muted)]"> (or attach files)</span> : null}</label>
          <textarea
            id={`${id}-answer`}
            rows={6}
            maxLength={ASSIGNMENT_ANSWER_MAX}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            className="w-full rounded-xl border border-black/15 px-3 py-2 text-base focus:ring-2 focus:outline-none"
          />
          {filesOn ? (
            <div className="space-y-2">
              {kept.length || picked.length ? (
                <ul className="space-y-1.5" aria-label="Attached files">
                  {kept.map((f) => fileRow(f.name, f.size, preview ? null : fileHref(f), () => setKept(kept.filter((k) => k.path !== f.path))))}
                  {picked.map((f, i) => fileRow(f.name, f.size, null, () => setPicked(picked.filter((_, j) => j !== i))))}
                </ul>
              ) : null}
              {room > 0 ? (
                <>
                  <input ref={input} id={`${id}-files`} type="file" multiple accept={ASSIGNMENT_FILE_ACCEPT} className="sr-only" onChange={(e) => pick(e.target.files)} disabled={pending} />
                  <label htmlFor={`${id}-files`} className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-black/15 px-3 py-2 text-sm font-medium hover:bg-black/[0.03]">
                    <Paperclip className="size-4" /> Attach files
                  </label>
                </>
              ) : null}
              <p className="text-[13px] text-[var(--muted)]">Up to {ASSIGNMENT_MAX_FILES} files: PDF, Word, Excel, PowerPoint or photos, 10 MB each. Only you and the {team} see them.</p>
            </div>
          ) : null}
          {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
          <button type="submit" disabled={pending || (!answer.trim() && kept.length + picked.length === 0)} className="rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50" style={{ backgroundColor: color }}>
            {pending ? (status ?? "Handing in…") : sub ? "Hand in again" : "Hand in"}
          </button>
        </form>
      ) : (
        <div className="space-y-1">
          <p className="text-sm font-medium">Your answer</p>
          {sub!.answer ? <p className="rounded-xl border border-black/10 p-3 text-[15px] whitespace-pre-wrap text-[var(--text-soft)]">{sub!.answer}</p> : null}
          {sub!.files?.length ? <ul className="space-y-1.5" aria-label="Your files">{sub!.files.map((f) => fileRow(f.name, f.size, preview ? null : fileHref(f)))}</ul> : null}
          {sub!.status === "submitted" ? <p className="text-sm text-[var(--muted)]">Waiting for the {team} to review it.</p> : null}
        </div>
      )}
    </section>
  );
}
