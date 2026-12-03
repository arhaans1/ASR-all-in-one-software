"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MediaPicker } from "@/components/media-picker";
import { Button, Input } from "@/components/ui";

/** Optional image for a team post: pick from the media library or paste an https link. Clears when the form resets. */
export function PostImageField() {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const clear = () => setUrl("");
    form.addEventListener("reset", clear);
    return () => form.removeEventListener("reset", clear);
  }, []);
  const set = (value: string) => {
    if (input.current) input.current.value = value;
    setUrl(value);
  };
  const preview = /^https:\/\/\S+$/.test(url.trim());
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Input ref={input} name="imageUrl" type="url" placeholder="Image (optional): pick one or paste an https:// link" aria-label="Image link" defaultValue="" onChange={(e) => setUrl(e.target.value)} />
        <MediaPicker onPick={set} />
      </div>
      {preview ? (
        <div className="relative w-fit">
          {/* eslint-disable-next-line @next/next/no-img-element -- any https image, chosen by the team */}
          <img src={url.trim()} alt="" className="max-h-40 rounded-md border border-line object-contain" />
          <Button type="button" size="sm" variant="ghost" className="absolute top-1 right-1 bg-surface/80" aria-label="Remove the image" onClick={() => set("")}>
            <X />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
