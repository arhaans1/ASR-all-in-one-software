"use client";

import type { MediaFolder } from "@asr/core/media-client";
import { Loader2, Upload } from "lucide-react";
import { useParams } from "next/navigation";
import { useRef, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { uploadImageForField } from "@/lib/upload-image";

/**
 * Upload an image from the device into the account's Library (the given folder, with the person's own session and
 * Library checks), then hand back its public address: the Upload twin of "Add from Library" for image fields. Big
 * photos are made smaller in the browser first, and a failed upload shows a message (lib/upload-image.ts).
 */
export function ImageUploadButton({ folder = "other", onUploaded, subAccountId, label = "Upload", disabled }: { folder?: MediaFolder; onUploaded: (url: string) => void; subAccountId?: string; label?: string; disabled?: boolean }) {
  const params = useParams<{ subAccountId?: string }>();
  const sub = subAccountId ?? params.subAccountId;
  const input = useRef<HTMLInputElement>(null);
  const [busy, start] = useTransition();
  if (!sub) return null;
  const upload = (file: File) =>
    start(async () => {
      const res = await uploadImageForField(sub, file, folder);
      if (!res.ok) return void toast.error(res.error);
      onUploaded(res.url);
      toast.success("Image uploaded. It's in your Library too.");
    });
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        aria-label={`${label} an image`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload(file);
        }}
      />
      <Button type="button" size="sm" variant="secondary" disabled={busy || disabled} onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="animate-spin" /> : <Upload />} {label}
      </Button>
    </>
  );
}
