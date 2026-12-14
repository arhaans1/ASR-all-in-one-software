"use client";

import { formFileSize, formUploadTokenName, isFormUploadToken } from "@asr/core/form-file";
import { Loader2, Paperclip, X } from "lucide-react";
import { useRef, useState } from "react";

/**
 * A form's "File upload" question (docs/FORMS.md "File upload"): the visitor picks a file (or up to the question's
 * "Allow up to N files"), each going straight to Storage through a one-time address from /api/forms/<form>/upload;
 * the question's value is then the signed upload token (a list of them when it takes several), and the server checks
 * the files' bytes when the form is sent. In a preview nothing is uploaded.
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
  maxFiles,
  accept,
  typesText,
  preview,
  onChange,
}: {
  id: string;
  formId: string;
  fieldId: string;
  /** The upload token(s) so far: the files are shown again after moving between a form's steps. */
  value: string | string[] | undefined;
  invalid: boolean;
  describedBy?: string;
  required: boolean;
  /** The question's largest file (formFileMaxMb). */
  maxMb: number;
  /** How many files it takes (formFileMaxCount). */
  maxFiles: number;
  /** The picker's accept list and the types in words (formFileAccept, formFileTypesText). */
  accept: string;
  typesText: string;
  preview: boolean;
  onChange: (v: string | string[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked[]>(() =>
    (Array.isArray(value) ? value : [value ?? ""]).filter(isFormUploadToken).map((token, i) => ({ key: `${i}-${token.slice(-12)}`, name: formUploadTokenName(token), size: null, token })),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function update(next: Picked[]) {
    setPicked(next);
    const tokens = next.map((p) => p.token);
    onChange(maxFiles > 1 ? tokens : (tokens[0] ?? ""));
  }

  async function upload(file: File): Promise<string> {
    if (preview) return "";
    const res = await fetch(`/api/forms/${formId}/upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fieldId, name: file.name, size: file.size }),
    });
    const started = (await res.json().catch(() => ({}))) as { url?: string; contentType?: string; token?: string; error?: string };
    if (!res.ok || !started.url || !started.token) throw new Error(started.error || `"${file.name}" couldn't be uploaded. Please try again.`);
    const put = await fetch(started.url, { method: "PUT", headers: { "content-type": started.contentType ?? "application/octet-stream", "x-upsert": "false" }, body: file });
    if (!put.ok) throw new Error(`"${file.name}" couldn't be uploaded. Check your connection and try again.`);
    return started.token;
  }

  async function pick(list: FileList | null) {
    const files = list ? [...list] : [];
    if (input.current) input.current.value = "";
    if (!files.length) return;
    setProblem(null);
    const room = maxFiles - picked.length;
    if (files.length > room) return setProblem(maxFiles > 1 ? `You can attach up to ${maxFiles} files.` : "Remove the file first to attach another.");
    const big = files.find((f) => f.size > maxMb * 1024 * 1024);
    if (big) return setProblem(`"${big.name}" is over ${maxMb} MB. Files can be up to ${maxMb} MB.`);
    setBusy(true);
    let next = picked;
    try {
      for (const file of files) {
        const token = await upload(file);
        next = [...next, { key: `${Date.now()}-${next.length}-${file.name}`, name: file.name, size: file.size, token }];
        update(next);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The file couldn't be uploaded. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function remove(key: string) {
    setProblem(null);
    update(picked.filter((p) => p.key !== key));
  }

  const full = picked.length >= maxFiles;
  return (
    <div data-testid="form-file-field" className="space-y-2">
      {picked.map((p) => (
        <div key={p.key} className="asr-file flex items-center gap-2 rounded-xl border border-current/15 bg-white/90 px-3.5 py-2.5 text-[15px] text-[#0b0b10]">
          <Paperclip className="size-4 shrink-0 opacity-60" />
          <span className="min-w-0 flex-1 truncate">{p.name}</span>
          {p.size !== null ? <span className="shrink-0 text-xs opacity-60">{formFileSize(p.size)}</span> : null}
          <button type="button" onClick={() => remove(p.key)} className="shrink-0 rounded-full p-1 opacity-60 hover:bg-black/5 hover:opacity-100" aria-label={`Remove ${p.name}`}>
            <X className="size-4" />
          </button>
        </div>
      ))}
      {full && !busy ? null : (
        <label
          htmlFor={id}
          className={`asr-file flex cursor-pointer flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-xl border border-dashed px-3.5 py-4 text-center text-[15px] transition hover:bg-current/5 ${invalid ? "border-red-500" : "border-current/25"}`}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Paperclip className="size-4 opacity-60" />}
          <span>{busy ? "Uploading…" : picked.length ? "Add another file" : maxFiles > 1 ? "Choose files" : "Choose a file"}</span>
          <span className="text-xs opacity-60">
            {typesText} · up to {maxMb} MB{maxFiles > 1 ? ` each, ${maxFiles} files at most` : ""}
          </span>
        </label>
      )}
      <input
        ref={input}
        id={id}
        type="file"
        accept={accept}
        multiple={maxFiles > 1}
        className="sr-only"
        disabled={busy || full}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        onChange={(e) => void pick(e.target.files)}
      />
      {problem ? (
        <p className="asr-field-error mt-1 text-sm text-red-600" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

type Picked = { key: string; name: string; size: number | null; token: string };
