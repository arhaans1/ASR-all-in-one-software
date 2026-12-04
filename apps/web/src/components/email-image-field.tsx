"use client";

import { Loader2, Upload } from "lucide-react";
import { useParams } from "next/navigation";
import { useRef, useTransition } from "react";
import { toast } from "sonner";
import { uploadMediaImageAction } from "@/app/media-actions";
import { MediaPicker } from "@/components/media-picker";
import { Button, Input, Label } from "@/components/ui";

/**
 * The email designer's image address with Upload (saved to the media library's "Emails" folder with the person's own
 * session) and Library (pick an image already there). Library images are public links, so they show in any inbox.
 */
export function EmailImageField({ value, onChange }: { value: string; onChange: (url: string) => void }) {
  const { subAccountId } = useParams<{ subAccountId?: string }>();
  const input = useRef<HTMLInputElement>(null);
  const [busy, start] = useTransition();

  const upload = (file: File) =>
    start(async () => {
      const form = new FormData();
      form.set("file", file);
      form.set("folder", "emails");
      const res = await uploadMediaImageAction(subAccountId!, form);
      if (!res.ok) return void toast.error(res.error);
      onChange(res.data.url);
      toast.success("Image uploaded to the media library (Emails).");
    });

  return (
    <div>
      <Label>Image</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="min-w-0 flex-1" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Image address" placeholder="https://… (a public image link)" />
        {subAccountId ? (
          <>
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              aria-label="Upload an image"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) upload(file);
              }}
            />
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? <Loader2 className="animate-spin" /> : <Upload />} Upload
            </Button>
            <MediaPicker onPick={onChange} />
          </>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted">PNG, JPEG, WebP or GIF up to 10 MB. About 1200 px wide and under 1 MB loads fast in every inbox.</p>
    </div>
  );
}
