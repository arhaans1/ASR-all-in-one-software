"use client";

import { HardDrive } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { importDriveDocsAction } from "@/app/studio-actions";
import { Button } from "@/components/ui";
import { driveDocText, driveImageFile, drivePickerConfig, pickDriveFiles } from "@/lib/google-drive";

const MAX_DOCS = 10;

/** Project Studio: Google Docs, Slides, Sheets or text files become drafts (one each). Hidden until set up. */
export function DriveDocsImport({ subAccountId }: { subAccountId: string }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  if (!drivePickerConfig()) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={busy}
      onClick={() =>
        start(async () => {
          try {
            const { token, files } = await pickDriveFiles("docs");
            if (!files.length) return;
            if (files.length > MAX_DOCS) return void toast.error(`Pick up to ${MAX_DOCS} documents at a time.`);
            const docs: { title: string; text: string }[] = [];
            for (const file of files) {
              try {
                docs.push({ title: file.name.replace(/\.(txt|md|csv)$/i, ""), text: await driveDocText(token, file) });
              } catch (error) {
                toast.error(error instanceof Error ? error.message : `Couldn't read "${file.name}".`);
              }
            }
            if (!docs.length) return;
            const res = await importDriveDocsAction(subAccountId, docs);
            if (!res.ok) return void toast.error(res.error);
            toast.success(res.data.length === 1 ? "Imported 1 document as a draft." : `Imported ${res.data.length} documents as drafts.`);
            if (res.data.length === 1) router.push(`/s/${subAccountId}/project-studio/${res.data[0]}`);
            else router.refresh();
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Google Drive import didn't finish.");
          }
        })
      }
    >
      <HardDrive /> {busy ? "Importing…" : "Import from Google Drive"}
    </Button>
  );
}

/** Media library: picked images are handed to the usual upload (the person's own session). Hidden until set up. */
export function DriveImagesImport({ disabled, onFiles }: { disabled?: boolean; onFiles: (files: File[]) => Promise<void> | void }) {
  const [busy, start] = useTransition();
  if (!drivePickerConfig()) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled || busy}
      onClick={() =>
        start(async () => {
          try {
            const { token, files } = await pickDriveFiles("images");
            const out: File[] = [];
            for (const file of files.slice(0, 50)) {
              try {
                out.push(await driveImageFile(token, file));
              } catch (error) {
                toast.error(error instanceof Error ? error.message : `Couldn't read "${file.name}".`);
              }
            }
            if (out.length) await onFiles(out);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Google Drive import didn't finish.");
          }
        })
      }
    >
      <HardDrive /> {busy ? "Importing…" : "From Google Drive"}
    </Button>
  );
}
