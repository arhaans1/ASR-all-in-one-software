"use client";

import { FileUp, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { cn } from "./cn";
import { fileAccepted, formatBytes } from "./format";

/**
 * A file field people can click or drop a file on. It names the chosen file and its size, and refuses a file of the
 * wrong type or over `maxBytes` before anything is uploaded (the server still checks). Inside a normal form: the file
 * goes up with it under `name`. `required` stops the form from being sent with no file chosen.
 */
export function FileDropzone({
  name,
  accept,
  maxBytes,
  required,
  label = "Choose a file or drag it here",
  inputLabel,
  hint,
  className,
  disabled,
}: {
  name: string;
  accept?: string;
  maxBytes?: number;
  required?: boolean;
  label?: string;
  /** The file input's accessible name, when it should differ from the visible label. */
  inputLabel?: string;
  hint?: string;
  className?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  // When the form is reset (e.g. after a successful upload), forget the chosen file too.
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const onReset = () => {
      setFile(null);
      setError(null);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  const take = (files: FileList | null) => {
    const f = files?.[0];
    setError(null);
    if (!f) return setFile(null);
    if (!fileAccepted(f, accept)) return reject("That type of file isn't accepted here.");
    if (maxBytes && f.size > maxBytes) return reject(`That file is ${formatBytes(f.size)}; the limit is ${formatBytes(maxBytes)}.`);
    setFile({ name: f.name, size: f.size });
  };
  const reject = (message: string) => {
    if (input.current) input.current.value = "";
    setFile(null);
    setError(message);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (disabled || !input.current || !e.dataTransfer.files.length) return;
    input.current.files = e.dataTransfer.files;
    take(e.dataTransfer.files);
  };
  const clear = () => {
    if (input.current) input.current.value = "";
    setFile(null);
    setError(null);
  };

  return (
    <div className={className}>
      <label
        htmlFor={id}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={cn(
          "relative flex cursor-pointer items-center gap-3 rounded-xl border border-dashed px-4 py-3.5 text-sm transition-colors",
          over ? "border-brand bg-brand-soft" : error ? "border-danger/60 bg-danger/5" : "border-line-strong bg-surface hover:border-brand/60 hover:bg-surface-muted/60",
          disabled && "pointer-events-none opacity-60",
        )}
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-muted text-muted">
          <FileUp className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          {file ? (
            <>
              <span className="block truncate font-medium text-ink">{file.name}</span>
              <span className="block text-xs text-muted">{formatBytes(file.size)} · click to choose another</span>
            </>
          ) : (
            <>
              <span className="block font-medium text-ink">{label}</span>
              {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
            </>
          )}
        </span>
        <input
          ref={input}
          id={id}
          type="file"
          name={name}
          accept={accept}
          aria-label={inputLabel}
          required={required}
          disabled={disabled}
          onChange={(e) => take(e.currentTarget.files)}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
        {file ? (
          <button type="button" onClick={(e) => (e.preventDefault(), clear())} className="relative z-10 rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Remove the chosen file">
            <X className="size-4" />
          </button>
        ) : null}
      </label>
      {error ? (
        <p role="alert" className="mt-1.5 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
