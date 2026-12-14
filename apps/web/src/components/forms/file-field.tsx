"use client";

import { FORM_FILE_ACCEPT, formFileSize } from "@asr/core/form-file";
import { Loader2, Paperclip, X } from "lucide-react";
import { useRef, useState } from "react";

/**
 * A form's "File upload" question (docs/FORMS.md "File upload"): the visitor picks one file, which goes straight to
 * Storage through a one-time address from /api/forms/<form>/upload; the question's value is then the signed upload
 * token, and the server checks the file's bytes when the form is sent. In a preview nothing is uploaded.
 */
export function FileField({
  id,
  formId,
  fieldId,
  value,
  invalid,
  describedBy,
  required,
  maxMb,
  preview,
  onChange,
}: {
  id: string;
  formId: string;
  fieldId: string;
  value: string;
  invalid: boolean;
  describedBy?: string;
  required: boolean;
  /** The question's largest file (formFileMaxMb). */
  maxMb: number;
  preview: boolean;
  onChange: (v: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ name: string; size: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    setProblem(null);
    if (file.size > maxMb * 1024 * 1024) return setProblem(`"${file.name}" is over ${maxMb} MB. Files can be up to ${maxMb} MB.`);
    if (preview) {
      setPicked({ name: file.name, size: file.size });
      return;
    }
    setBusy(true);
    onChange("");
    try {
      const res = await fetch(`/api/forms/${formId}/upload`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fieldId, name: file.name, size: file.size }),
      });
      const started = (await res.json().catch(() => ({}))) as { url?: string; contentType?: string; token?: string; error?: string };
      if (!res.ok || !started.url || !started.token) throw new Error(started.error || "The file couldn't be uploaded. Please try again.");
      const put = await fetch(started.url, { method: "PUT", headers: { "content-type": started.contentType ?? "application/octet-stream", "x-upsert": "false" }, body: file });
      if (!put.ok) throw new Error("The file couldn't be uploaded. Check your connection and try again.");
      setPicked({ name: file.name, size: file.size });
      onChange(started.token);
    } catch (error) {
      setPicked(null);
      setProblem(error instanceof Error ? error.message : "The file couldn't be uploaded. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    setPicked(null);
    setProblem(null);
    onChange("");
  }

  const has = picked && (value || preview);
  return (
    <div data-testid="form-file-field">
      {has ? (
        <div className="asr-file flex items-center gap-2 rounded-xl border border-current/15 bg-white/90 px-3.5 py-2.5 text-[15px] text-[#0b0b10]">
          <Paperclip className="size-4 shrink-0 opacity-60" />
          <span className="min-w-0 flex-1 truncate">{picked.name}</span>
          <span className="shrink-0 text-xs opacity-60">{formFileSize(picked.size)}</span>
          <button type="button" onClick={clear} className="shrink-0 rounded-full p-1 opacity-60 hover:bg-black/5 hover:opacity-100" aria-label={`Remove ${picked.name}`}>
            <X className="size-4" />
          </button>
        </div>
      ) : (
        <label
          htmlFor={id}
          className={`asr-file flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed px-3.5 py-4 text-[15px] transition hover:bg-current/5 ${invalid ? "border-red-500" : "border-current/25"}`}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Paperclip className="size-4 opacity-60" />}
          <span>{busy ? "Uploading…" : "Choose a file"}</span>
          <span className="text-xs opacity-60">PDF, Word, Excel, PowerPoint or a photo · up to {maxMb} MB</span>
        </label>
      )}
      <input
        ref={input}
        id={id}
        type="file"
        accept={FORM_FILE_ACCEPT}
        className="sr-only"
        disabled={busy}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        onChange={(e) => void pick(e.target.files?.[0])}
      />
      {problem ? (
        <p className="asr-field-error mt-1 text-sm text-red-600" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
