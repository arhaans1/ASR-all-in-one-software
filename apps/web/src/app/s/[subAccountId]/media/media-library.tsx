"use client";

import { MEDIA_FOLDER_LABELS, MEDIA_FOLDERS, type MediaItem } from "@asr/core/media-client";
import { Archive, ArchiveRestore, Copy, FileText, Sparkles, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { archiveMediaAction, updateMediaAction } from "@/app/media-actions";
import { DriveImagesImport } from "@/components/drive-import";
import { Badge, Button, Card, EmptyState, Input, Select } from "@/components/ui";
import { uploadToLibrary } from "@/lib/media-upload";

export function MediaLibrary({ subAccountId, items, folder, archived }: { subAccountId: string; items: MediaItem[]; folder: string | null; archived: boolean }) {
  const [busy, start] = useTransition();
  const [target, setTarget] = useState(folder ?? "other");
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const send = async (files: File[]) => {
    for (const file of files) {
      const res = await uploadToLibrary(subAccountId, file, target);
      if (!res.ok) toast.error(`${file.name}: ${res.error}`);
    }
    router.refresh();
  };
  const upload = (files: FileList | null) =>
    start(async () => {
      await send(Array.from(files ?? []));
      if (input.current) input.current.value = "";
    });
  return (
    <>
      {!archived ? (
        <Card className="mb-4 flex flex-wrap items-center gap-2 p-4">
          <Select aria-label="Upload into folder" className="h-9 w-48" value={target} onChange={(e) => setTarget(e.target.value)}>
            {MEDIA_FOLDERS.map((f) => (
              <option key={f} value={f}>
                {MEDIA_FOLDER_LABELS[f]}
              </option>
            ))}
          </Select>
          <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime" multiple className="hidden" onChange={(e) => upload(e.target.files)} aria-label="Files to upload" />
          <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>
            <Upload /> {busy ? "Uploading…" : "Upload"}
          </Button>
          <DriveImagesImport disabled={busy} onFiles={(files) => start(() => send(files))} />
          <span className="text-xs text-muted">Images: PNG, JPEG, WebP or GIF, up to 10 MB (logos work best as transparent PNGs). Videos for social posts: MP4 or MOV, up to 50 MB.</span>
        </Card>
      ) : null}
      {items.length === 0 ? (
        <EmptyState icon={Sparkles} title={archived ? "Nothing archived" : "No images here yet"}>
          {archived ? "Archived images show up here." : "Upload images, or generate mockups, banners and ads in Project Studio."}
        </EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((m) => (
            <MediaCard key={m.id} subAccountId={subAccountId} item={m} />
          ))}
        </ul>
      )}
    </>
  );
}

function MediaCard({ subAccountId, item, }: { subAccountId: string; item: MediaItem }) {
  const [busy, start] = useTransition();
  const [name, setName] = useState(item.name);
  const [tags, setTags] = useState(item.tags.join(", "));
  const router = useRouter();
  const save = (input: { name?: string; folder?: string; tags?: string[] }) =>
    start(async () => {
      const res = await updateMediaAction(subAccountId, item.id, input);
      if (!res.ok) return void toast.error(res.error);
      router.refresh();
    });
  return (
    <li>
      <Card className="overflow-hidden">
        {item.mime === "application/pdf" ? (
          <a href={item.url} target="_blank" rel="noreferrer" className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-surface-muted text-muted" aria-label={`Open ${item.name}`}>
            <FileText className="size-10" /> <span className="text-xs font-medium">PDF</span>
          </a>
        ) : item.mime.startsWith("video/") ? (
          <video src={item.url} controls preload="metadata" className="aspect-square w-full bg-surface-muted object-contain" aria-label={item.name} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.url} alt={item.name} loading="lazy" className="aspect-square w-full bg-surface-muted object-contain" />
        )}
        <div className="space-y-2 p-3 text-xs">
          <Input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== item.name && save({ name })} className="h-8 text-xs" />
          <p className="flex flex-wrap items-center gap-1 text-muted">
            {item.width && item.height ? `${item.width}×${item.height}` : null}
            {item.generated ? <Badge tone="neutral">Generated</Badge> : null}
            {item.quality === "high" ? <Badge tone="success">High quality</Badge> : item.generated ? <Badge tone="warning">Draft quality</Badge> : null}
            {item.role ? <span className="font-mono">{item.role}</span> : null}
          </p>
          <Input aria-label="Tags" placeholder="tags, comma-separated" value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => tags !== item.tags.join(", ") && save({ tags: tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean) })} className="h-8 text-xs" />
          <div className="flex items-center gap-1">
            <Select aria-label="Folder" className="h-8 flex-1 py-0 text-xs" value={item.folder} disabled={busy} onChange={(e) => save({ folder: e.target.value })}>
              {MEDIA_FOLDERS.map((f) => (
                <option key={f} value={f}>
                  {MEDIA_FOLDER_LABELS[f]}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="ghost" aria-label={`Copy link to ${item.name}`} onClick={() => navigator.clipboard.writeText(item.url).then(() => toast.success("Link copied. Paste it into any image field."))}>
              <Copy />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`${item.archived ? "Bring back" : "Archive"} ${item.name}`}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const res = await archiveMediaAction(subAccountId, item.id, !item.archived);
                  if (!res.ok) return void toast.error(res.error);
                  router.refresh();
                })
              }
            >
              {item.archived ? <ArchiveRestore /> : <Archive />}
            </Button>
          </div>
          {item.draftUrl ? (
            <a className="text-brand hover:underline" href={item.draftUrl} target="_blank" rel="noreferrer">
              Draft version
            </a>
          ) : null}
        </div>
      </Card>
    </li>
  );
}
