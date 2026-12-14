"use client";

import { INTAKE_FILE_ACCEPT_LABELS, intakeFileInputAccept, type IntakeField, type IntakeQuestionFile } from "@asr/core/client-intake-form";
import { FileText, FileVideo, Loader2, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { putFile } from "@/lib/media-upload";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
type Added = { file: IntakeQuestionFile; ticked: string[]; completion: number };

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** What a file question needs from the server (app/s/[subAccountId]/onboarding/question-file-actions.ts). */
export type QuestionFileActions = {
  onUploadImage: (form: FormData) => Promise<Result<Added>>;
  onStart: (input: { section: string; field: string; name: string; mime: string; size: number }) => Promise<Result<{ path: string; url: string; headers: Record<string, string>; storage: "supabase" | "r2"; mime: string }>>;
  onFinish: (input: { section: string; field: string; path: string; name: string; mime: string; size: number; storage: "supabase" | "r2" }) => Promise<Result<Added>>;
  onRemove: (id: string) => Promise<Result<{ completion: number }>>;
  onLink: (id: string) => Promise<Result<{ url: string }>>;
};

/**
 * One of the agency's own file questions in the onboarding form (docs/ONBOARDING-REVAMP.md "Onboarding form: file
 * questions and conditions"): its files, an upload button for what it takes, and remove. The files go to the Library.
 */
export function QuestionFiles({
  id,
  sectionKey,
  field,
  files,
  hint,
  actions,
  onAdded,
  onRemoved,
}: {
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

  async function addOne(file: File): Promise<Added | string> {
    if (IMAGE_TYPES.includes(file.type)) {
      const form = new FormData();
      form.set("section", sectionKey);
      form.set("field", field.key);
      form.set("file", file);
      const res = await actions.onUploadImage(form);
      return res.ok ? res.data : res.error;
    }
    const start = await actions.onStart({ section: sectionKey, field: field.key, name: file.name, mime: file.type, size: file.size });
    if (!start.ok) return start.error;
    if (!(await putFile(start.data, file))) return "The file didn't upload. Check your connection and try again.";
    const done = await actions.onFinish({ section: sectionKey, field: field.key, path: start.data.path, name: file.name, mime: start.data.mime, size: file.size, storage: start.data.storage });
    return done.ok ? done.data : done.error;
  }

  async function add(list: File[]) {
    const take = list.slice(0, Math.max(0, field.maxFiles - count.current));
    if (take.length < list.length) toast.error(`"${field.label}" takes up to ${field.maxFiles} file${field.maxFiles === 1 ? "" : "s"}.`);
    setBusy((b) => b + take.length);
    for (const file of take) {
      const res = await addOne(file);
      setBusy((b) => Math.max(0, b - 1));
      if (typeof res === "string") toast.error(`${file.name}: ${res}`);
      else onAdded(res);
    }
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
