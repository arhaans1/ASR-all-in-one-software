"use client";

import type { ObjectImportResult, ObjectImportRow } from "@asr/core";
import { AlertTriangle, CheckCircle2, Download, Loader2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import Papa from "papaparse";
import { useState } from "react";
import { Button, Label } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { importRecordsAction } from "./actions";

/** Same as OBJECT_IMPORT_MAX_ROWS in @asr/core (the server checks it). */
const MAX_ROWS = 1000;

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Import records from a CSV file (docs/CONTACTS.md "Custom objects"): the file is read in the browser; the server
 * matches columns to the object's name label and fields, links contacts by email or phone and reports skipped rows.
 */
export function ImportRecords({ subAccountId, objectId, pluralName, primaryLabel, fieldLabels }: { subAccountId: string; objectId: string; pluralName: string; primaryLabel: string; fieldLabels: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ObjectImportRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ObjectImportResult | null>(null);
  const reset = () => {
    setRows(null);
    setFileName("");
    setError(null);
    setResult(null);
  };

  function sample() {
    const header = [primaryLabel, ...fieldLabels, "Contact email"].map(csvCell).join(",");
    const url = URL.createObjectURL(new Blob([`﻿${header}\n`], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${pluralName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-sample.csv` });
    a.click();
    URL.revokeObjectURL(url);
  }

  function readFile(file: File) {
    reset();
    if (!/\.(csv|txt)$/i.test(file.name) && file.type !== "text/csv") return setError("Please choose a .csv file. In Excel or Google Sheets use File → Download/Save as → CSV.");
    if (file.size > 2 * 1024 * 1024) return setError("That file is larger than 2 MB.");
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: "greedy",
      transformHeader: (h) => h.replace(/^﻿/, "").trim(),
      complete: (res) => {
        const headers = (res.meta.fields ?? []).filter(Boolean);
        const wanted = primaryLabel.trim().toLowerCase();
        if (!headers.some((h) => h.toLowerCase() === wanted || h.toLowerCase() === "name")) return setError(`We couldn't find a “${primaryLabel}” column. The first row needs the column names.`);
        if (!res.data.length) return setError("We couldn't find any rows in that file.");
        if (res.data.length > MAX_ROWS) return setError(`That file has ${res.data.length} rows. Import up to ${MAX_ROWS} at a time.`);
        setFileName(file.name);
        setRows(res.data.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "__parsed_extra").map(([k, v]) => [k, String(v ?? "")]))));
      },
      error: () => setError("We couldn't read that file. Is it a valid CSV?"),
    });
  }

  async function submit() {
    if (!rows) return;
    setBusy(true);
    setError(null);
    const r = await importRecordsAction(subAccountId, objectId, rows);
    setBusy(false);
    if (r.error || !r.result) return setError(r.error ?? "Something went wrong. Try again.");
    setResult(r.result);
    router.refresh();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
      trigger={
        <Button variant="secondary">
          <Upload /> Import CSV
        </Button>
      }
      title={`Import ${pluralName.toLowerCase()}`}
      description={`One row per record. Up to ${MAX_ROWS} rows at a time.`}
    >
      <div className="space-y-4 text-sm" data-import-records>
        <div className="space-y-2 text-muted">
          <p>
            The first row names the columns: <strong className="text-ink">{primaryLabel}</strong> (needed)
            {fieldLabels.length ? <>, then any of {fieldLabels.map((l, i) => <span key={l}>{i ? ", " : ""}<strong className="text-ink">{l}</strong></span>)}</> : null}. Add a{" "}
            <strong className="text-ink">Contact email</strong> or <strong className="text-ink">Contact phone</strong> column to link each record to that contact.
          </p>
          <button type="button" onClick={sample} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
            <Download className="size-4" /> Download a sample file
          </button>
        </div>
        <div>
          <Label htmlFor={`records-csv-${objectId}`}>CSV file</Label>
          <input
            id={`records-csv-${objectId}`}
            type="file"
            accept=".csv,text/csv"
            className="mt-1 block w-full max-w-full text-sm"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) readFile(f);
            }}
          />
        </div>
        {error ? (
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-danger/10 p-3 text-danger">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}
          </p>
        ) : null}
        {rows && !result ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-ink">
              {rows.length} {rows.length === 1 ? "row" : "rows"} in {fileName}
            </p>
            <Button onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Upload />} Import
            </Button>
          </div>
        ) : null}
        {result ? (
          <div role="status" className="space-y-2" data-import-result>
            <p className="flex items-center gap-2 font-medium text-ink">
              <CheckCircle2 className="size-4 text-success" /> Added {result.added} {result.added === 1 ? "record" : "records"}
              {result.linked ? `, ${result.linked} linked to a contact` : ""}.
            </p>
            {result.ignored.length ? <p className="text-muted">Left out (no matching field): {result.ignored.join(", ")}.</p> : null}
            {result.failed.length ? (
              <div>
                <p className="text-danger">
                  {result.failed.length} {result.failed.length === 1 ? "row was" : "rows were"} skipped:
                </p>
                <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-auto pl-5 text-muted">
                  {result.failed.slice(0, 50).map((f) => (
                    <li key={f.line}>
                      Line {f.line}: {f.error}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
