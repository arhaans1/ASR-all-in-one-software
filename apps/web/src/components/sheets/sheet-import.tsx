"use client";

import { HardDrive, Upload } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { importSheetAction } from "@/app/s/[subAccountId]/sheets/actions";
import { FormDialog } from "@/components/form-dialog";
import { Button, Field, Input, Label } from "@/components/ui";
import { DOC_MIME, drivePickerConfig, pickDriveFiles } from "@/lib/google-drive";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * "Import" on the Sheets list (docs/SHEETS.md "Import and export"): an Excel or CSV file, a Google Sheets link (shared as
 * "Anyone with the link"), or, when Google Drive is set up, a Google Sheet or CSV picked from Drive. Each becomes a new
 * sheet with its tabs, formulas and formatting.
 */
export function SheetImport({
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
      title="Import a spreadsheet"
      description="Excel files, CSV files and Google Sheets become sheets here, with their tabs, formulas, formatting, merged cells and frozen rows."
      action={importSheetAction.bind(null, subAccountId)}
      submitLabel="Import"
    >
      <div>
        <Label htmlFor="sheet-import-file" hint="Up to 10 MB">
          Excel or CSV file (.xlsx, .csv)
        </Label>
        <Input id="sheet-import-file" name="file" type="file" accept={`.xlsx,.csv,.tsv,${XLSX_MIME},text/csv,text/tab-separated-values`} />
      </div>
      <Field label="Or a Google Sheets link" name="link" type="url" placeholder="https://docs.google.com/spreadsheets/d/…" hint='Shared as "Anyone with the link"' />
      {folderId ? <input type="hidden" name="folderId" value={folderId} /> : null}
      <DrivePick subAccountId={subAccountId} folderId={folderId} />
    </FormDialog>
  );
}

/** A Google Sheet (as its Excel export) or a CSV file from the person's Drive (their own Google sign-in). Hidden until set up. */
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
            const google = file.mimeType === DOC_MIME.sheet;
            if (!google && file.mimeType !== "text/csv") return void toast.error(`"${file.name}" isn't a Google Sheet or CSV file.`);
            const url = google
              ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(XLSX_MIME)}`
              : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`;
            const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
            if (!res.ok) return void toast.error(res.status === 403 || res.status === 404 ? "Google didn't let us open that file." : `Google Drive answered ${res.status}.`);
            const form = new FormData();
            const name = google ? `${file.name}.xlsx` : /\.csv$/i.test(file.name) ? file.name : `${file.name}.csv`;
            form.set("file", new File([await res.blob()], name, { type: google ? XLSX_MIME : "text/csv" }));
            if (folderId) form.set("folderId", folderId);
            // Opens the new sheet when it worked.
            const result = await importSheetAction(subAccountId, {}, form);
            if (result?.error) toast.error(result.error);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Google Drive import didn't finish.");
          }
        })
      }
    >
      <HardDrive /> {busy ? "Importing…" : "Pick a Google Sheet from Drive"}
    </Button>
  );
}
