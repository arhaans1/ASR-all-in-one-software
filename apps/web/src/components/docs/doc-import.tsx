"use client";

import { HardDrive, Upload } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { importDocAction } from "@/app/s/[subAccountId]/docs/import-action";
import { FormDialog } from "@/components/form-dialog";
import { Button, Field, Input, Label } from "@/components/ui";
import { DOC_MIME, drivePickerConfig, pickDriveFiles } from "@/lib/google-drive";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * "Import" on the Docs list (docs/DOCS.md "Import and export"): a Word file, a Google Docs link (shared as "Anyone with
 * the link"), or, when Google Drive is set up, a Google Doc picked from Drive (any sharing). Each becomes an editable
 * doc with its comments; the Word file is kept for download.
 */
export function DocImport({
  subAccountId,
  folderId = null,
  open,
  onOpenChange,
}: {
  subAccountId: string;
  /** The Library folder it goes into (null: none). */
  folderId?: string | null;
  /** Opened from the Library's "New file" menu instead of its own button. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        open !== undefined ? null : (
          <>
            <Upload /> Import
          </>
        )
      }
      triggerVariant="secondary"
      plusIcon={false}
      title="Import a document"
      description="Word files and Google Docs become editable docs here, with their headings, formatting, tables, images and comments."
      action={importDocAction.bind(null, subAccountId)}
      submitLabel="Import"
    >
      <div>
        <Label htmlFor="doc-import-file" hint="Up to 10 MB">
          Word file (.docx)
        </Label>
        <Input id="doc-import-file" name="file" type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" />
      </div>
      <Field label="Or a Google Docs link" name="link" type="url" placeholder="https://docs.google.com/document/d/…" hint='Shared as "Anyone with the link"' />
      {folderId ? <input type="hidden" name="folderId" value={folderId} /> : null}
      <DrivePick subAccountId={subAccountId} folderId={folderId} />
    </FormDialog>
  );
}

/** A Google Doc from the person's Drive (their own Google sign-in), sent as its Word export. Hidden until set up. */
function DrivePick({ subAccountId, folderId }: { subAccountId: string; folderId: string | null }) {
  const [busy, start] = useTransition();
  if (!drivePickerConfig()) return null;
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={busy}
      onClick={() =>
        start(async () => {
          try {
            const { token, files } = await pickDriveFiles("docs");
            const file = files[0];
            if (!file) return;
            if (file.mimeType !== DOC_MIME.doc) return void toast.error(`"${file.name}" isn't a Google Doc.`);
            const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) return void toast.error(res.status === 403 || res.status === 404 ? "Google didn't let us open that file." : `Google Drive answered ${res.status}.`);
            const form = new FormData();
            form.set("file", new File([await res.blob()], `${file.name}.docx`, { type: DOCX_MIME }));
            form.set("source", "google_doc");
            if (folderId) form.set("folderId", folderId);
            // Opens the new doc when it worked.
            const result = await importDocAction(subAccountId, {}, form);
            if (result?.error) toast.error(result.error);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Google Drive import didn't finish.");
          }
        })
      }
    >
      <HardDrive /> {busy ? "Importing…" : "Pick a Google Doc from Drive"}
    </Button>
  );
}
