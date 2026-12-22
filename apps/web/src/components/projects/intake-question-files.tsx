"use client";

import { INTAKE_FILE_ACCEPT_LABELS, intakeFileInputAccept, type IntakeField, type IntakeQuestionFile } from "@asr/core/client-intake-form";
import { FileText, FileVideo, Loader2, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { addUploads } from "@/lib/upload-store";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
type Added = { file: IntakeQuestionFile; ticked: string[]; completion: number };

/** What a file question needs from the server (app/s/[subAccountId]/onboarding/question-file-actions.ts). */
export type QuestionFileActions = {
  onRemove: (id: string) => Promise<Result<{ completion: number }>>;
  onLink: (id: string) => Promise<Result<{ url: string }>>;
};

/**
 * One of the agency's own file questions in the onboarding form (docs/ONBOARDING-REVAMP.md "Onboarding form: file
 * questions and conditions"): its files, an upload button for what it takes, and remove. The files go to the Library.
 */
export function QuestionFiles({
  subAccountId,
  id,
  sectionKey,
  field,
  files,
  hint,
  actions,
  onAdded,
  onRemoved,
}: {
  subAccountId: string;
  id: string;
  sectionKey: string;
  field: Extract<IntakeField, { kind: "file" }>;
  files: IntakeQuestionFile[];
  hint?: string;
  actions: QuestionFileActions;
  onAdded: (res: Added) => void;
  onRemoved: (id: string) => void;
}) {
  const [busy, setBusy] = useState(0);
  const count = useRef(files.length);
  count.current = files.length;
  const room = field.maxFiles - files.length;

  async function add(list: File[]) {
    const take = list.slice(0, Math.max(0, field.maxFiles - count.current));
    if (take.length < list.length) toast.error(`"${field.label}" takes up to ${field.maxFiles} file${field.maxFiles === 1 ? "" : "s"}.`);
    setBusy((b) => b + take.length);
    // Through the upload tray, so big files show their progress and carry on after a dropped connection.
    await Promise.all(
      addUploads(subAccountId, take.map((file) => ({ file, target: { kind: "question", section: sectionKey, field: field.key } }))).map(async ({ name, result }) => {
        const res = await result;
        setBusy((b) => Math.max(0, b - 1));
        if (!res.ok) toast.error(`${name}: ${res.error}`);
        else if (res.done.kind === "question") onAdded(res.done);
      }),
    );
  }

  async function remove(f: IntakeQuestionFile) {
    const res = await actions.onRemove(f.id);
    if (!res.ok) return void toast.error(res.error);
    onRemoved(f.id);
    toast.success("Removed");
  }

  async function open(f: IntakeQuestionFile) {
    if (f.url) return void window.open(f.url, "_blank", "noopener");
    const res = await actions.onLink(f.id);
    if (!res.ok) return void toast.error(res.error);
    window.open(res.data.url, "_blank", "noopener");
  }

  return (
    <fieldset data-testid={`question-files-${field.key}`}>
      <legend className="mb-1 text-sm font-medium text-ink">
        {field.label} {hint ? <span className="font-normal text-muted">({hint.toLowerCase()})</span> : null}
      </legend>
      <p className="mb-2 text-xs text-muted">
        {field.help ? `${field.help} ` : ""}
        {INTAKE_FILE_ACCEPT_LABELS[field.accept]}, up to {field.maxFiles} file{field.maxFiles === 1 ? "" : "s"}.
      </p>
      {files.length ? (
        <ul className="mb-2 divide-y divide-line rounded-lg border border-line">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              {f.mime.startsWith("image/") && f.url ? (
                // eslint-disable-next-line @next/next/no-img-element -- public library files of any size
                <img src={f.url} alt="" className="size-8 shrink-0 rounded object-cover" loading="lazy" />
              ) : f.mime.startsWith("video/") ? (
                <FileVideo className="size-5 shrink-0 text-muted" aria-hidden />
              ) : (
                <FileText className="size-5 shrink-0 text-muted" aria-hidden />
              )}
              <button type="button" onClick={() => void open(f)} className="min-w-0 flex-1 truncate text-left text-ink hover:underline">
                {f.name}
              </button>
              <button type="button" onClick={() => void remove(f)} className="rounded-md p-1 text-muted hover:text-danger" aria-label={`Remove ${f.name}`}>
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {room > 0 ? (
        <label htmlFor={id} className={cn(buttonClass("secondary", "sm"), "cursor-pointer focus-within:ring-2 focus-within:ring-brand/40")}>
          <input
            id={id}
            type="file"
            multiple={room > 1}
            accept={intakeFileInputAccept(field.accept)}
            className="sr-only"
            onChange={(e) => {
              const list = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              void add(list);
            }}
          />
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
          {busy ? `Uploading ${busy}…` : files.length ? "Add more" : "Upload"}
        </label>
      ) : null}
    </fieldset>
  );
}

/** A document on a file question, opened on a 10-minute signed link (the team's view of the answers). */
export function OpenQuestionFile({ id, name, onLink }: { id: string; name: string; onLink: (id: string) => Promise<Result<{ url: string }>> }) {
  return (
    <button
      type="button"
      className="text-left text-brand hover:underline"
      onClick={async () => {
        const res = await onLink(id);
        if (!res.ok) return void toast.error(res.error);
        window.open(res.data.url, "_blank", "noopener");
      }}
    >
      {name}
    </button>
  );
}
