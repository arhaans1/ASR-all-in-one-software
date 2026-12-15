"use client";

import {
  CONTACT_FILE_ACCEPT,
  CONTACT_FILES_PER_UPLOAD,
  contactFileKind,
  contactFileOpensInline,
  contactFileProblem,
  formatFileSize,
} from "@asr/core/contact-file-types";
import { Download, File as FileIcon, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Loader2, Paperclip, Presentation, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type DragEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { zoneTime } from "@/lib/zone-time";
import { deleteContactFileAction, finishContactFileUploadAction, startContactFileUploadAction } from "./file-actions";
import { LinkedCard } from "./record-shell";

export type FileRow = { id: string; name: string; sizeBytes: number; mimeType: string; uploadedByName: string | null; createdAt: Date };

const KIND_ICON = {
  image: FileImage,
  pdf: FileText,
  doc: FileText,
  sheet: FileSpreadsheet,
  slides: Presentation,
  audio: FileAudio,
  video: FileVideo,
  zip: FileArchive,
  text: FileIcon,
} as const;
const KIND_TONE: Record<keyof typeof KIND_ICON, string> = {
  image: "bg-brand/10 text-brand",
  pdf: "bg-danger/10 text-danger",
  doc: "bg-brand/10 text-brand",
  sheet: "bg-success/10 text-success",
  slides: "bg-warning/10 text-warning",
  audio: "bg-surface-muted text-muted",
  video: "bg-surface-muted text-muted",
  zip: "bg-surface-muted text-muted",
  text: "bg-surface-muted text-muted",
};
const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

/**
 * Files (docs/CONTACTS.md "Files"): contracts, IDs, briefs and photos kept on the contact. People who can edit contacts
 * upload them (the button, or drop files on the card) straight to Storage, open or download them, and remove them.
 */
export function FilesCard({
  subAccountId,
  contactId,
  userId,
  files,
  canEdit,
  timeZone,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  files: FileRow[];
  canEdit: boolean;
  timeZone: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<{ key: string; name: string }[]>([]);
  const [over, setOver] = useState(false);
  // Files added or removed here show straight away; the page's own list catches up when it loads again.
  const [added, setAdded] = useState<FileRow[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [, refresh] = useTransition();
  const href = (id: string, download = false) => `/s/${subAccountId}/contacts/${contactId}/files/${id}${download ? "?download=1" : ""}`;

  async function upload(list: FileList | File[] | null) {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    if (picked.length > CONTACT_FILES_PER_UPLOAD) toast.error(`Add up to ${CONTACT_FILES_PER_UPLOAD} files at a time; the first ${CONTACT_FILES_PER_UPLOAD} are uploading.`);
    const todo = picked.slice(0, CONTACT_FILES_PER_UPLOAD).filter((f) => {
      const problem = contactFileProblem(f);
      if (problem) toast.error(problem);
      return !problem;
    });
    if (!todo.length) return;
    const rows = todo.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name, file: f }));
    setUploading((u) => [...u, ...rows.map(({ key, name }) => ({ key, name }))]);
    let count = 0;
    await Promise.all(
      rows.map(async ({ key, file }) => {
        try {
          const started = await startContactFileUploadAction(subAccountId, contactId, { name: file.name, size: file.size, type: file.type });
          if (!started.ok) throw new Error(started.error);
          const put = await fetch(started.data.url, { method: "PUT", headers: { "content-type": started.data.contentType, "x-upsert": "false" }, body: file });
          if (!put.ok) throw new Error(`“${file.name}” didn't upload. Please try again.`);
          const done = await finishContactFileUploadAction(subAccountId, contactId, { path: started.data.path, name: file.name });
          if (!done.ok) throw new Error(done.error);
          const row: FileRow = { ...done.data, createdAt: new Date(done.data.createdAt) };
          setAdded((a) => [row, ...a.filter((x) => x.id !== row.id)]);
          count++;
        } catch (e) {
          toast.error(e instanceof Error && e.message ? e.message : `“${file.name}” didn't upload. Please try again.`);
        } finally {
          setUploading((u) => u.filter((x) => x.key !== key));
        }
      }),
    );
    if (input.current) input.current.value = "";
    if (count) {
      toast.success(count === 1 ? "File added." : `${count} files added.`);
      refresh(() => router.refresh());
    }
  }

  const onDrop = (e: DragEvent) => {
    if (!canEdit) return;
    e.preventDefault();
    setOver(false);
    void upload(e.dataTransfer.files);
  };
  const dragging = (e: DragEvent) => {
    if (!canEdit || !Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    setOver(true);
  };

  const fromPage = new Set(files.map((f) => f.id));
  const shown = [...added.filter((f) => !fromPage.has(f.id)), ...files]
    .filter((f) => !removed.includes(f.id))
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const count = shown.length + uploading.length;
  return (
    <LinkedCard
      id="files"
      userId={userId}
      title="Files"
      icon={<Paperclip />}
      meta={count ? String(shown.length) : undefined}
      testId="files-card"
      actions={
        canEdit ? (
          <>
            <input
              ref={input}
              type="file"
              multiple
              accept={CONTACT_FILE_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label="Files to add"
              data-testid="contact-file-input"
              onChange={(e) => void upload(e.currentTarget.files)}
            />
            <Button variant="ghost" size="sm" onClick={() => input.current?.click()} disabled={uploading.length > 0}>
              <Upload className="size-3.5" aria-hidden />
              Upload
            </Button>
          </>
        ) : null
      }
    >
      <div
        onDragOver={dragging}
        onDragEnter={dragging}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn("relative transition-colors", over && "bg-brand/5 ring-2 ring-brand/40 ring-inset")}
      >
        {count === 0 ? (
          canEdit ? (
            <button
              type="button"
              onClick={() => input.current?.click()}
              className="m-3 flex w-[calc(100%-1.5rem)] flex-col items-center gap-1 rounded-lg border border-dashed border-line px-4 py-5 text-center text-sm text-muted transition-colors hover:border-control-border hover:bg-surface-muted hover:text-ink"
            >
              <Upload className="size-4" aria-hidden />
              <span className="font-medium text-ink">Drop files here or click to upload</span>
              <span className="text-xs">Contracts, IDs, briefs, photos. Up to 25 MB each.</span>
            </button>
          ) : (
            <p className="px-4 py-3 text-sm text-muted">No files yet.</p>
          )
        ) : (
          <ul className="divide-y divide-line" aria-label="Files">
            {uploading.map((u) => (
              <li key={u.key} className="flex items-center gap-3 px-4 py-2.5 text-sm" data-uploading="">
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-muted text-muted">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-ink">{u.name}</p>
                  <p className="text-xs text-muted">Uploading…</p>
                </div>
              </li>
            ))}
            {shown.map((f) => {
              const kind = contactFileKind(f.mimeType);
              const Icon = KIND_ICON[kind];
              const inline = contactFileOpensInline(f.mimeType);
              return (
                <li key={f.id} className="group flex items-center gap-3 px-4 py-2.5 text-sm" data-file={f.name}>
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-md", KIND_TONE[kind])} aria-hidden>
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <a
                      href={href(f.id, !inline)}
                      target={inline ? "_blank" : undefined}
                      rel={inline ? "noopener" : undefined}
                      className="block truncate font-medium text-ink hover:text-brand hover:underline"
                      title={f.name}
                    >
                      {f.name}
                    </a>
                    <p className="truncate text-xs text-muted">
                      {formatFileSize(f.sizeBytes)} · {zoneTime(f.createdAt, timeZone, DAY)}
                      {f.uploadedByName ? ` · ${f.uploadedByName}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity @md:opacity-0 @md:group-focus-within:opacity-100 @md:group-hover:opacity-100">
                    <a href={href(f.id, true)} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Download ${f.name}`} title="Download">
                      <Download className="size-4" aria-hidden />
                    </a>
                    {canEdit ? <RemoveFileButton subAccountId={subAccountId} contactId={contactId} fileId={f.id} name={f.name} onRemoved={() => setRemoved((r) => [...r, f.id])} /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {over ? (
          <p className="pointer-events-none absolute inset-0 grid place-items-center bg-surface/80 text-sm font-medium text-brand" aria-hidden>
            Drop to upload
          </p>
        ) : null}
      </div>
    </LinkedCard>
  );
}

function RemoveFileButton({
  subAccountId,
  contactId,
  fileId,
  name,
  onRemoved,
}: {
  subAccountId: string;
  contactId: string;
  fileId: string;
  name: string;
  onRemoved: () => void;
}) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      className="grid size-8 place-items-center rounded-md text-muted hover:bg-danger/10 hover:text-danger disabled:opacity-60"
      aria-label={`Remove ${name}`}
      title="Remove"
      onClick={() => {
        if (!confirm(`Remove “${name}” from this contact? This can't be undone.`)) return;
        start(async () => {
          const r = await deleteContactFileAction(subAccountId, contactId, fileId, undefined);
          if (r?.error) toast.error(r.error);
          else {
            onRemoved();
            if (r?.message) toast.success(r.message);
          }
        });
      }}
    >
      {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
    </button>
  );
}
