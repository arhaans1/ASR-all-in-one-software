"use client";

import type { Editor } from "@tiptap/react";
import { toast } from "sonner";
import { uploadDocImageAction } from "@/app/s/[subAccountId]/docs/actions";

const IMAGE_MAX = 10 * 1024 * 1024;

/** Uploads an image to the doc's folder in Storage (docs/DOCS.md "Images") and gives its link. */
export type UploadDocImage = (file: File) => Promise<string>;

export function docImageUploader(subAccountId: string, docId: string): UploadDocImage {
  return async (file) => {
    const form = new FormData();
    form.set("file", file);
    const res = await uploadDocImageAction(subAccountId, docId, form).catch(() => ({ ok: false as const, error: "The image couldn't be uploaded. Check your connection." }));
    if (!res.ok) throw new Error(res.error);
    return res.url;
  };
}

/** Pasted or dropped image files: uploaded one by one, each put in where it was dropped (or at the cursor). */
export function insertImageFiles(editor: Editor, upload: UploadDocImage, files: File[], pos?: number): boolean {
  const images = files.filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type));
  if (!images.length) return false;
  for (const file of images) {
    if (file.size > IMAGE_MAX) {
      toast.error(`"${file.name}" is over 10 MB.`);
      continue;
    }
    const pending = toast.loading(`Uploading "${file.name}"…`);
    void upload(file)
      .then((src) => {
        const chain = editor.chain().focus();
        (pos !== undefined ? chain.insertContentAt(pos, { type: "image", attrs: { src, alt: file.name.replace(/\.[a-z0-9]+$/i, "") } }) : chain.setImage({ src, alt: file.name.replace(/\.[a-z0-9]+$/i, "") })).run();
        toast.dismiss(pending);
      })
      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : "The image couldn't be uploaded.", { id: pending }));
  }
  return true;
}
