"use client";

import { MEDIA_FOLDER_LABELS, MEDIA_FOLDERS, type MediaItem } from "@asr/core/media-client";
import { Images } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { listMediaAction } from "@/app/media-actions";
import { thumbUrl } from "@/lib/thumb";
import { Button, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";

/** "Insert from the Library" for image fields (page and funnel editors). */
export function MediaPicker({ onPick }: { onPick: (url: string) => void }) {
  const { subAccountId } = useParams<{ subAccountId: string }>();
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const [busy, start] = useTransition();
  useEffect(() => {
    if (!open || !subAccountId) return;
    start(async () => {
      const res = await listMediaAction(subAccountId, folder || null);
      if (!res.ok) return void toast.error(res.error);
      setItems(res.data);
    });
  }, [open, folder, subAccountId]);
  if (!subAccountId) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      wide
      title="Library"
      description="Pick an image for this field."
      trigger={
        <Button size="sm" variant="ghost" aria-label="Choose from the Library">
          <Images /> Library
        </Button>
      }
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <Select aria-label="Folder" className="h-8 w-48 py-0 text-xs" value={folder} onChange={(e) => setFolder(e.target.value)}>
          <option value="">All folders</option>
          {MEDIA_FOLDERS.map((f) => (
            <option key={f} value={f}>
              {MEDIA_FOLDER_LABELS[f]}
            </option>
          ))}
        </Select>
        <Link href={`/s/${subAccountId}/media`} className="text-xs text-brand hover:underline" target="_blank">
          Upload or manage images →
        </Link>
      </div>
      {busy && !items ? <p className="text-sm text-muted">Loading…</p> : null}
      {items && !items.length ? <p className="text-sm text-muted">No images in this folder yet.</p> : null}
      <ul className="grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto">
        {items?.map((m) => (
          <li key={m.id}>
            <button
              type="button"
              className="block w-full overflow-hidden rounded-lg border border-line text-left hover:border-brand"
              onClick={() => {
                onPick(m.url);
                setOpen(false);
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbUrl(m.url)} alt={m.name} loading="lazy" decoding="async" className="aspect-square w-full bg-surface-muted object-contain" />
              <span className="block truncate px-2 py-1 text-xs text-muted">{m.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
