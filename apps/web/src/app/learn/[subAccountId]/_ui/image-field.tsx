"use client";

import { ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 1600;

/**
 * Lets a member attach one image to a post. Anything over 5 MB is refused here (and again on the
 * server). The browser shrinks the image (at most 1600 px, WebP or JPEG) before it's sent, so uploads
 * stay small on phones; the server re-encodes it anyway.
 */
export function MemberImageField() {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Cleared after a successful post (the form resets): drop the preview too.
    const form = input.current?.form;
    const onReset = () => setPreview(null);
    form?.addEventListener("reset", onReset);
    return () => form?.removeEventListener("reset", onReset);
  }, []);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  function clear() {
    if (input.current) input.current.value = "";
    setPreview(null);
  }

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return clear();
    if (!file.type.startsWith("image/")) {
      setError("Only images can be attached.");
      return clear();
    }
    if (file.size > MAX_BYTES) {
      setError("That image is over 5 MB. Choose a smaller one.");
      return clear();
    }
    setBusy(true);
    try {
      const small = await shrink(file);
      const dt = new DataTransfer();
      dt.items.add(small);
      e.target.files = dt.files;
      setPreview(URL.createObjectURL(small));
    } catch {
      // The browser couldn't shrink it (e.g. HEIC on some browsers): send the original; the server checks it.
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <input ref={input} type="file" name="image" accept="image/*" onChange={onChange} className="hidden" aria-label="Attach an image" />
      {preview ? (
        <div className="relative inline-block">
          {/* eslint-disable-next-line @next/next/no-img-element -- local preview of the chosen file */}
          <img src={preview} alt="Image to post" className="max-h-48 rounded-lg ring-1 ring-black/10" />
          <button type="button" onClick={clear} aria-label="Remove image" className="absolute top-1 right-1 rounded-full bg-black/60 p-1 text-white">
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => input.current?.click()} disabled={busy} className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-black disabled:opacity-50">
          <ImagePlus className="size-4" /> {busy ? "Preparing…" : preview ? "Change image" : "Add image"}
        </button>
        <span className="text-[13px] text-[var(--muted)]">Up to 5 MB</span>
      </div>
      {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}
    </div>
  );
}

async function shrink(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob =
    (await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.82))) ?? (await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85)));
  if (!blob) throw new Error("couldn't encode");
  // Keep the original if it was already smaller (e.g. a small PNG icon).
  if (blob.size >= file.size) return file;
  const ext = blob.type === "image/webp" ? "webp" : "jpg";
  return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "image"}.${ext}`, { type: blob.type });
}
