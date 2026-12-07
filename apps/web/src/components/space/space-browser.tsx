"use client";

import { MEDIA_FOLDER_LABELS, SPACE_FOLDERS, type MediaFolderItem, type MediaItem, type SpaceFolder } from "@asr/core/media-client";
import { ChevronRight, Download, Eye, FileText, FileVideo, Folder, FolderInput, FolderPlus, MoreVertical, Pencil, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type DragEvent, type FormEvent } from "react";
import { toast } from "sonner";
import {
  archiveSpaceFileAction,
  createSpaceFolderAction,
  deleteSpaceFolderAction,
  finishSpaceVideoAction,
  moveSpaceFileAction,
  moveSpaceFolderAction,
  renameSpaceFileAction,
  renameSpaceFolderAction,
  startSpaceVideoAction,
  uploadSpaceFileAction,
} from "@/app/s/[subAccountId]/dashboard/space/actions";
import { Button, EmptyState, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";

const VIDEO = ["video/mp4", "video/quicktime"];
const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf,video/mp4,video/quicktime";
const sizeLabel = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const downloadUrl = (m: MediaItem) => `${m.url}?download=${encodeURIComponent(m.name)}`;
type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;

/**
 * Space (docs/ONBOARDING-REVAMP.md §4): one library folder, Google Drive style. Folders inside folders, multi-file
 * upload (button or drop), preview, download, rename, move and delete. The team manages everything; the client manages
 * the files and folders they added (RLS decides either way; the menus only hide what would be refused).
 */
export function SpaceBrowser({
  subAccountId,
  folder,
  folders,
  currentId,
  items,
  userId,
  team,
}: {
  subAccountId: string;
  folder: SpaceFolder;
  folders: MediaFolderItem[];
  currentId: string | null;
  items: MediaItem[];
  userId: string;
  team: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [progress, setProgress] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<MediaItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const base = `/s/${subAccountId}/dashboard/space?folder=${folder}`;
  const href = (id: string | null) => (id ? `${base}&in=${id}` : base);
  const children = folders.filter((f) => f.parentId === currentId);
  const trail: MediaFolderItem[] = [];
  for (let f = folders.find((x) => x.id === currentId); f && trail.length < 50; f = folders.find((x) => x.id === f!.parentId)) trail.unshift(f);
  const mine = (createdBy: string | null) => team || createdBy === userId;

  const run = <T,>(fn: () => Promise<Result<T>>, done?: string) =>
    start(async () => {
      const res = await fn();
      if (failed(res)) return void toast.error(res.error);
      if (done) toast.success(done);
      router.refresh();
    });

  const uploadOne = async (file: File): Promise<string | null> => {
    if (!VIDEO.includes(file.type)) {
      const form = new FormData();
      form.set("file", file);
      form.set("folder", folder);
      if (currentId) form.set("folderId", currentId);
      const res = await uploadSpaceFileAction(subAccountId, form);
      return failed(res) ? res.error : null;
    }
    const s = await startSpaceVideoAction(subAccountId, { mime: file.type, size: file.size, folder });
    if (failed(s)) return s.error;
    const put = await fetch(s.data.signedUrl, { method: "PUT", headers: { "content-type": file.type, "x-upsert": "false" }, body: file }).catch(() => null);
    if (!put?.ok) return "The video didn't upload. Check your connection and try again.";
    const done = await finishSpaceVideoAction(subAccountId, { path: s.data.path, name: file.name, mime: file.type, size: file.size, folder, folderId: currentId });
    return failed(done) ? done.error : null;
  };
  const upload = (files: File[]) => {
    if (!files.length) return;
    start(async () => {
      let ok = 0;
      for (const [i, file] of files.entries()) {
        setProgress(files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : "Uploading…");
        const error = await uploadOne(file);
        if (error) toast.error(`${file.name}: ${error}`);
        else ok++;
      }
      setProgress(null);
      if (input.current) input.current.value = "";
      if (ok) toast.success(ok === 1 ? "File uploaded" : `${ok} files uploaded`);
      router.refresh();
    });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    upload(Array.from(e.dataTransfer.files));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Folder path" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm">
          <Link href={href(null)} className={cn("rounded-md px-1.5 py-0.5 hover:bg-surface-muted", trail.length ? "text-muted" : "font-semibold text-ink")}>
            {MEDIA_FOLDER_LABELS[folder]}
          </Link>
          {trail.map((f, i) => (
            <span key={f.id} className="flex items-center gap-1">
              <ChevronRight className="size-3.5 text-subtle" aria-hidden />
              <Link href={href(f.id)} aria-current={i === trail.length - 1 ? "page" : undefined} className={cn("rounded-md px-1.5 py-0.5 hover:bg-surface-muted", i === trail.length - 1 ? "font-semibold text-ink" : "text-muted")}>
                {f.name}
              </Link>
            </span>
          ))}
        </nav>
        <NameDialog
          title="New folder"
          label="Folder name"
          submit="Create"
          trigger={
            <Button type="button" variant="secondary" size="sm" disabled={busy}>
              <FolderPlus /> New folder
            </Button>
          }
          onSave={(name) => createSpaceFolderAction(subAccountId, { folder, parentId: currentId, name })}
          onDone={() => router.refresh()}
        />
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" aria-label="Files to upload" onChange={(e) => upload(Array.from(e.target.files ?? []))} />
        <Button type="button" size="sm" disabled={busy} onClick={() => input.current?.click()}>
          <Upload /> {progress ?? "Upload"}
        </Button>
      </div>

      <div
        data-testid="space-drop"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn("min-h-64 rounded-xl border-2 border-dashed p-3 transition-colors", dragging ? "border-brand bg-brand-soft/40" : "border-transparent")}
      >
        {!children.length && !items.length ? (
          <EmptyState icon={Folder} title="Nothing here yet">
            Drop files here or press Upload. Images, PDFs and MP4 / MOV videos.
          </EmptyState>
        ) : (
          <>
            {children.length ? (
              <section aria-label="Folders" className="mb-5">
                <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Folders</h3>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {children.map((f) => (
                    <li key={f.id} className="group flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 hover:border-line-strong">
                      <Folder className="size-5 shrink-0 fill-brand-soft text-brand" aria-hidden />
                      <Link href={href(f.id)} className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">{f.name}</span>
                        <span className="block text-xs text-muted">
                          {f.files} {f.files === 1 ? "file" : "files"}
                          {f.folders ? ` · ${f.folders} ${f.folders === 1 ? "folder" : "folders"}` : ""}
                        </span>
                      </Link>
                      {mine(f.createdBy) ? <FolderMenu subAccountId={subAccountId} item={f} folders={folders} onDone={() => router.refresh()} run={run} /> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {items.length ? (
              <section aria-label="Files">
                <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Files</h3>
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {items.map((m) => (
                    <FileTile key={m.id} subAccountId={subAccountId} item={m} folder={folder} folders={folders} canEdit={mine(m.createdBy)} onPreview={() => setPreview(m)} onDone={() => router.refresh()} run={run} />
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)} title={preview?.name ?? ""} description={preview ? `${sizeLabel(preview.sizeBytes)}${preview.width && preview.height ? ` · ${preview.width}×${preview.height}` : ""}` : undefined} extraWide>
        {preview ? (
          <div className="space-y-4">
            <div className="flex max-h-[70vh] items-center justify-center overflow-hidden rounded-lg bg-surface-muted">
              {preview.mime.startsWith("video/") ? (
                <video src={preview.url} controls className="max-h-[70vh] w-full" aria-label={preview.name} />
              ) : preview.mime === "application/pdf" ? (
                <iframe src={preview.url} title={preview.name} className="h-[70vh] w-full bg-white" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- public library files
                <img src={preview.url} alt={preview.name} className="max-h-[70vh] object-contain" />
              )}
            </div>
            <div className="flex justify-end gap-2">
              <a href={preview.url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center rounded-lg px-3 text-sm text-muted hover:bg-surface-muted hover:text-ink">
                Open in a new tab
              </a>
              <a href={downloadUrl(preview)} download={preview.name} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-sm font-medium text-white hover:opacity-90">
                <Download className="size-4" /> Download
              </a>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

function Thumb({ item }: { item: MediaItem }) {
  if (item.mime.startsWith("image/"))
    // eslint-disable-next-line @next/next/no-img-element -- public library files
    return <img src={item.url} alt="" loading="lazy" className="aspect-[4/3] w-full bg-surface-muted object-contain" />;
  const Icon = item.mime.startsWith("video/") ? FileVideo : FileText;
  return (
    <span className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 bg-surface-muted text-muted">
      <Icon className="size-8" aria-hidden />
      <span className="text-xs font-medium uppercase">{item.mime === "application/pdf" ? "PDF" : "Video"}</span>
    </span>
  );
}

/** Folder names in a library folder as an indented list for "Move to" (a folder can't go inside itself). */
function folderOptions(folders: MediaFolderItem[], skip?: string) {
  const out: { id: string; label: string }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of folders.filter((x) => x.parentId === parent)) {
      if (f.id === skip) continue;
      out.push({ id: f.id, label: `${"  ".repeat(depth)}${f.name}` });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 1);
  return out;
}

function FolderMenu({
  subAccountId,
  item,
  folders,
  onDone,
  run,
}: {
  subAccountId: string;
  item: MediaFolderItem;
  folders: MediaFolderItem[];
  onDone: () => void;
  run: <T>(fn: () => Promise<Result<T>>, done?: string) => void;
}) {
  const [dialog, setDialog] = useState<"rename" | "move" | null>(null);
  const [parent, setParent] = useState(item.parentId ?? "");
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for folder ${item.name}`}>
            <MoreVertical className="size-4" />
          </button>
        }
      >
        <DropdownItem onSelect={() => setDialog("rename")}>
          <Pencil /> Rename
        </DropdownItem>
        <DropdownItem onSelect={() => setDialog("move")}>
          <FolderInput /> Move
        </DropdownItem>
        <DropdownItem danger onSelect={() => run(() => deleteSpaceFolderAction(subAccountId, item.id), "Folder removed. What was in it moved up a level.")}>
          <Trash2 /> Delete folder
        </DropdownItem>
      </DropdownMenu>
      <NameDialog open={dialog === "rename"} onOpenChange={(o) => setDialog(o ? "rename" : null)} title="Rename folder" label="Folder name" submit="Save" initial={item.name} onSave={(name) => renameSpaceFolderAction(subAccountId, item.id, name)} onDone={onDone} />
      <Dialog open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} title={`Move “${item.name}”`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setDialog(null);
            run(() => moveSpaceFolderAction(subAccountId, item.id, parent || null), "Folder moved");
          }}
        >
          <Select aria-label="Move into" value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">{MEDIA_FOLDER_LABELS[item.folder as SpaceFolder] ?? "Top level"} (top level)</option>
            {folderOptions(folders, item.id).map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
          <div className="flex justify-end">
            <Button type="submit" size="sm">Move</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

/** A file: thumbnail (opens the preview), name and size, and its menu. Rename / Move dialogs sit outside the menu. */
function FileTile({
  subAccountId,
  item,
  folder,
  folders,
  canEdit,
  onPreview,
  onDone,
  run,
}: {
  subAccountId: string;
  item: MediaItem;
  folder: SpaceFolder;
  folders: MediaFolderItem[];
  canEdit: boolean;
  onPreview: () => void;
  onDone: () => void;
  run: <T>(fn: () => Promise<Result<T>>, done?: string) => void;
}) {
  const [dialog, setDialog] = useState<"rename" | "move" | null>(null);
  const [target, setTarget] = useState<SpaceFolder>(folder);
  const [inside, setInside] = useState(item.folderId ?? "");
  const [pending, start] = useTransition();
  return (
    <li className="group overflow-hidden rounded-xl border border-line bg-surface hover:border-line-strong">
      <button type="button" onClick={onPreview} className="block w-full" aria-label={`Preview ${item.name}`}>
        <Thumb item={item} />
      </button>
      <div className="flex items-center gap-1 px-2.5 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-ink" title={item.name}>{item.name}</p>
          <p className="text-xs text-muted">{sizeLabel(item.sizeBytes)}</p>
        </div>
        <DropdownMenu
          trigger={
            <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for ${item.name}`}>
              <MoreVertical className="size-4" />
            </button>
          }
        >
          <DropdownItem onSelect={onPreview}>
            <Eye /> Preview
          </DropdownItem>
          <DropdownItem asChild>
            <a href={downloadUrl(item)} download={item.name}>
              <Download /> Download
            </a>
          </DropdownItem>
          {canEdit ? (
            <>
              <DropdownSeparator />
              <DropdownItem onSelect={() => setDialog("rename")}>
                <Pencil /> Rename
              </DropdownItem>
              <DropdownItem
                onSelect={() => {
                  setTarget(folder);
                  setInside(item.folderId ?? "");
                  setDialog("move");
                }}
              >
                <FolderInput /> Move
              </DropdownItem>
              <DropdownItem danger onSelect={() => run(() => archiveSpaceFileAction(subAccountId, item.id, true), "File deleted")}>
                <Trash2 /> Delete
              </DropdownItem>
            </>
          ) : null}
        </DropdownMenu>
      </div>
      {canEdit ? (
        <>
          <NameDialog open={dialog === "rename"} onOpenChange={(o) => setDialog(o ? "rename" : null)} title="Rename file" label="File name" submit="Save" initial={item.name} onSave={(name) => renameSpaceFileAction(subAccountId, item.id, name)} onDone={onDone} />
          <Dialog open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} title={`Move “${item.name}”`}>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                start(async () => {
                  const res = await moveSpaceFileAction(subAccountId, item.id, { folder: target, folderId: target === folder ? inside || null : null });
                  if (failed(res)) return void toast.error(res.error);
                  toast.success(`Moved to ${MEDIA_FOLDER_LABELS[target]}`);
                  setDialog(null);
                  onDone();
                });
              }}
            >
              <Select aria-label="Space folder" value={target} onChange={(e) => setTarget(e.target.value as SpaceFolder)}>
                {SPACE_FOLDERS.map((f) => (
                  <option key={f} value={f}>
                    {MEDIA_FOLDER_LABELS[f]}
                  </option>
                ))}
              </Select>
              {target === folder && folders.length ? (
                <Select aria-label="Folder inside" value={inside} onChange={(e) => setInside(e.target.value)}>
                  <option value="">Top level</option>
                  {folderOptions(folders).map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : null}
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={pending}>Move</Button>
              </div>
            </form>
          </Dialog>
        </>
      ) : null}
    </li>
  );
}

/** A small "name it" dialog: new folder, rename folder, rename file. */
function NameDialog({
  title,
  label,
  submit,
  initial = "",
  trigger,
  open,
  onOpenChange,
  onSave,
  onDone,
}: {
  title: string;
  label: string;
  submit: string;
  initial?: string;
  trigger?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSave: (name: string) => Promise<Result<unknown>>;
  onDone: () => void;
}) {
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [name, setName] = useState(initial);
  const [pending, start] = useTransition();
  const save = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const res = await onSave(name.trim());
      if (failed(res)) return void toast.error(res.error);
      setOpen(false);
      if (!initial) setName("");
      onDone();
    });
  };
  return (
    <Dialog
      trigger={trigger}
      open={isOpen}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setName(initial);
      }}
      title={title}
    >
      <form onSubmit={save} className="space-y-4">
        <Input aria-label={label} value={name} onChange={(e) => setName(e.target.value)} maxLength={initial ? 200 : 80} autoFocus required />
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm">Cancel</Button>
          </DialogClose>
          <Button type="submit" size="sm" disabled={pending || !name.trim()}>
            {submit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
