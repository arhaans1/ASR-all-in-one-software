"use client";

import { childFolders, type LibraryFile, type LibraryFolder, type LibraryPickKind } from "@asr/core/library-client";
import { lessonFileLabel } from "@asr/core/lesson-images";
import { FileText, Film, Images, Paperclip, Search, Upload } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ComponentProps } from "react";
import { pickLibraryMediaAction } from "@/app/media-actions";
import type { MediaFolder } from "@asr/core/media-client";
import { ImageUploadButton } from "@/components/image-upload-button";
import { uploadToLibrary } from "@/lib/media-upload";
import { thumbUrl } from "@/lib/thumb";
import { Button, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";

/**
 * "Add from Library": the one picker for every image or video field (docs/ONBOARDING-REVAMP.md "Add from Library"). It lists the
 * account's Library (folders, search), only public media files of the kind the field takes, as the signed-in person
 * (RLS), and hands back the picked file: its public address works on published pages and in the member portal,
 * whether it's kept in Supabase Storage or Cloudflare R2.
 *
 * - Controlled fields: `<LibraryPicker kind="video" onPick={(f) => set("videoUrl", f.url)} />` beside the link box.
 * - Plain form fields (`name` + `defaultValue`): `<MediaUrlInput kind="image" name="coverImageUrl" … />`, the link box
 *   with the button; picking fills the box as if typed, so "unsaved changes" and onChange still see it.
 */
/** `url`: the file's public address ("" for a private document, which only kinds "download" and "link" offer, by its id). */
export type PickedFile = Pick<LibraryFile, "id" | "name" | "mime" | "width" | "height"> & { url: string };

const KIND_TEXT: Record<LibraryPickKind, { what: string; none: string }> = {
  image: { what: "an image", none: "No images here yet." },
  video: { what: "a video", none: "No videos here yet." },
  media: { what: "an image or video", none: "No images or videos here yet." },
  download: { what: "any file (a document, image, video, audio, ZIP and more)", none: "No files here yet." },
  link: { what: "any file (a PDF, document, image, video and more)", none: "No files here yet." },
};

/** Folder options, depth-first, indented by level. */
function folderOptions(folders: LibraryFolder[]) {
  const out: { id: string; label: string }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const f of childFolders(folders, parentId)) {
      out.push({ id: f.id, label: `${"   ".repeat(depth)}${f.name}` });
      if (depth < 8) walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function LibraryPicker({
  kind = "image",
  onPick,
  label = "Add from Library",
  ariaLabel,
  subAccountId: subProp,
  disabled,
  className,
}: {
  kind?: LibraryPickKind;
  onPick: (file: PickedFile) => void;
  label?: string;
  /** A distinct name for screen readers when a form has more than one picker (the visible label stays). */
  ariaLabel?: string;
  /** Defaults to the client account in the address (/s/<id>/…). */
  subAccountId?: string;
  disabled?: boolean;
  className?: string;
}) {
  const params = useParams<{ subAccountId?: string }>();
  const subAccountId = subProp ?? params?.subAccountId;
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("all");
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const [folders, setFolders] = useState<LibraryFolder[] | null>(null);
  const [files, setFiles] = useState<LibraryFile[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Search as they type (after a pause).
  useEffect(() => {
    const t = setTimeout(() => setQuery(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    if (!open || !subAccountId) return;
    let stale = false;
    start(async () => {
      const res = await pickLibraryMediaAction(subAccountId, { kind, folderId: folder, query });
      if (stale) return;
      if (!res.ok) return void setError(res.error);
      setError(null);
      setFiles(res.data.files);
      setNext(res.data.next);
      if (res.data.folders) setFolders(res.data.folders);
    });
    return () => {
      stale = true;
    };
  }, [open, subAccountId, kind, folder, query]);

  if (!subAccountId) return null;
  const text = KIND_TEXT[kind];
  const anyFile = kind === "download" || kind === "link";
  const more = () =>
    start(async () => {
      const res = await pickLibraryMediaAction(subAccountId, { kind, folderId: folder, query, before: next });
      if (!res.ok) return void setError(res.error);
      setFiles((f) => [...(f ?? []), ...res.data.files]);
      setNext(res.data.next);
    });

  // Upload here and it's picked once it's in; the upload tray shows how far it is, also with this window closed.
  const upload = async (file: File) => {
    setError(null);
    setUploading(true);
    const res = await uploadToLibrary(subAccountId, file, "", folder === "all" || folder === "unfiled" ? null : folder);
    setUploading(false);
    if (!res.ok) return setError(res.error);
    const f = res.file;
    const video = f.mime.startsWith("video/");
    const image = f.mime.startsWith("image/");
    if (!anyFile && (!f.url || (kind === "image" ? !image : kind === "video" ? !video : !image && !video))) {
      return setError(`${f.name} is in the Library, but it can't be used here. Pick ${text.what}${video || image ? " in a format browsers can show" : ""}.`);
    }
    onPick({ id: f.id, url: f.url ?? "", name: f.name, mime: f.mime, width: f.width, height: f.height });
    setOpen(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      wide
      title="Add from Library"
      description={`Pick ${text.what} from this account's Library.${kind === "download" ? " Members download it from the lesson; renaming or moving it in the Library keeps it working." : kind === "link" ? " A link that opens it goes in. Anyone with the link can open the file: picking a private one turns its public link on (you can turn it off in the Library)." : kind !== "image" ? " Videos play in your own player on pages and in the member portal." : ""}`}
      trigger={
        <Button type="button" size="sm" variant="secondary" disabled={disabled} className={cn("shrink-0", className)} data-library-picker={kind} aria-label={ariaLabel}>
          {kind === "video" ? <Film /> : anyFile ? <Paperclip /> : <Images />} {label}
        </Button>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" />
          <Input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search by name" aria-label="Search the Library" className="pl-8" />
        </div>
        <Select aria-label="Folder" className="w-48" value={folder} onChange={(e) => setFolder(e.target.value)} disabled={!!query}>
          <option value="all">All folders</option>
          <option value="unfiled">Unfiled</option>
          {folders ? folderOptions(folders).map((f) => <option key={f.id} value={f.id}>{f.label}</option>) : null}
        </Select>
        <input
          ref={input}
          type="file"
          className="hidden"
          aria-label="File to upload to the Library"
          accept={kind === "image" ? "image/*" : kind === "video" ? "video/*" : kind === "media" ? "image/*,video/*" : undefined}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
        <Button type="button" size="sm" variant="secondary" disabled={uploading} onClick={() => input.current?.click()}>
          <Upload /> {uploading ? "Uploading…" : "Upload"}
        </Button>
        <Link href={`/s/${subAccountId}/media`} className="text-xs text-brand hover:underline" target="_blank">
          Open the Library →
        </Link>
      </div>
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      {busy && !files ? <p className="text-sm text-muted">Loading…</p> : null}
      {files && !files.length && !error ? <p className="text-sm text-muted">{query ? `Nothing called "${query}".` : text.none} Upload one, or add files in the Library and pick them here.</p> : null}
      <ul className={cn("grid max-h-[60vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 md:grid-cols-4", busy && files ? "opacity-60" : null)} data-library-picker-files>
        {files?.map((f) => {
          const video = f.mime.startsWith("video/");
          const doc = !f.url;
          return (
            <li key={f.id}>
              <button
                type="button"
                aria-label={`Pick ${f.name}`}
                className="group block w-full overflow-hidden rounded-lg border border-line text-left hover:border-brand focus-visible:border-brand focus-visible:outline-none"
                onClick={() => {
                  if (!f.url && !anyFile) return;
                  onPick({ id: f.id, url: f.url ?? "", name: f.name, mime: f.mime, width: f.width, height: f.height });
                  setOpen(false);
                }}
              >
                <span className="relative block aspect-square w-full bg-surface-muted">
                  {doc ? (
                    <span className="flex size-full flex-col items-center justify-center gap-1 text-muted" data-library-doc>
                      <FileText className="size-8" aria-hidden />
                      <span className="text-xs font-medium">{lessonFileLabel(f.mime, f.name)}</span>
                    </span>
                  ) : video ? (
                    <>
                      <video src={`${f.url}#t=0.5`} preload="metadata" muted playsInline className="size-full object-cover" />
                      <Film className="absolute right-1.5 bottom-1.5 size-5 rounded bg-black/60 p-0.5 text-white" aria-hidden />
                    </>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={thumbUrl(f.url ?? "")} alt="" loading="lazy" decoding="async" className="size-full object-contain" />
                  )}
                </span>
                <span className="block truncate px-2 py-1 text-xs text-muted group-hover:text-ink">{f.name}</span>
                {kind === "link" && doc ? <span className="block px-2 pb-1 text-[11px] text-muted">{f.publicLink ? "Public link on" : "Private: turns its link on"}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      {next ? (
        <div className="mt-3 text-center">
          <Button type="button" size="sm" variant="ghost" onClick={more} disabled={busy}>
            Load more
          </Button>
        </div>
      ) : null}
    </Dialog>
  );
}

/** Sets an input's value the way typing does, so React's onChange and forms' change tracking see it. */
export function fillInput(el: HTMLInputElement | HTMLTextAreaElement | null, value: string) {
  if (!el) return;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * A link box (image or video address) with "Add from Library" beside it, for plain form fields. Takes every <input>
 * prop (`name`, `defaultValue` or `value` + `onChange`, `placeholder`, `id`, …). Images can show a `preview` under the
 * box that follows what's in it, so an upload or a pick shows straight away, before the form is saved.
 */
export function MediaUrlInput({
  kind = "image",
  pickerLabel,
  upload,
  preview,
  className,
  ...props
}: ComponentProps<"input"> & {
  kind?: LibraryPickKind;
  pickerLabel?: string;
  /** Images: also an Upload button, saving into this Library folder. */
  upload?: MediaFolder;
  /** Images: a preview of the address in the box (its size and shape, and a name for screen readers). */
  preview?: { className: string; label: string };
}) {
  const ref = useRef<HTMLInputElement>(null);
  const editable = !(props.disabled || props.readOnly);
  const [typed, setTyped] = useState(String(props.defaultValue ?? ""));
  const current = (props.value !== undefined ? String(props.value) : typed).trim();
  const onChange: ComponentProps<"input">["onChange"] = (e) => {
    setTyped(e.target.value);
    props.onChange?.(e);
  };
  // A form reset puts the box back without a change event; read it again once the reset is done.
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const onReset = () => setTimeout(() => setTyped(ref.current?.value ?? ""));
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);
  return (
    <>
      <div className={cn("flex flex-wrap items-center gap-2", className)}>
        <Input ref={ref} type="url" {...props} onChange={onChange} className="min-w-0 flex-1 basis-48" />
        {editable && upload && kind === "image" ? <ImageUploadButton folder={upload} onUploaded={(url) => fillInput(ref.current, url)} /> : null}
        {editable ? <LibraryPicker kind={kind} label={pickerLabel} onPick={(f) => fillInput(ref.current, f.url)} /> : null}
      </div>
      {preview && kind === "image" && /^https?:\/\//i.test(current) ? (
        <div
          className={cn("mt-2 border border-line bg-cover bg-center", preview.className)}
          style={{ backgroundImage: `url(${JSON.stringify(current)})` }}
          role="img"
          aria-label={preview.label}
          data-media-preview={current}
        />
      ) : null}
    </>
  );
}
