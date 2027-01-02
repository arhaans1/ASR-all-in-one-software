"use client";

import type { ImportResult, ImportRow } from "@asr/core";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import Papa from "papaparse";
import { useRef, useState } from "react";
import { Badge, Button, buttonClass, Card, CardBody, CardHeader, cn, Input, Label, Select } from "@/components/ui";
import { importBatchAction } from "../actions";
import { guessMapping, SAMPLE_CSV, STANDARD_TARGETS, type Target } from "./mapping";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 20_000;
const BATCH = 500;

type Parsed = { fileName: string; headers: string[]; rows: Record<string, string>[] };
type Step = "upload" | "map" | "importing" | "done";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

export function ImportWizard({
  subAccountId,
  customFields,
}: {
  subAccountId: string;
  customFields: { key: string; label: string; group?: string | null }[];
}) {
  const [step, setStep] = useState<Step>("upload");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<Target[]>([]);
  const [onDuplicate, setOnDuplicate] = useState<"skip" | "update">("skip");
  const [extraTag, setExtraTag] = useState(`import-${new Date().toLocaleDateString("en-CA")}`);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const targets = [...STANDARD_TARGETS, ...customFields.map((f) => ({ value: `cf:${f.key}` as Target, label: `${f.label} (${f.group ?? "custom"})` }))];

  function readFile(file: File) {
    setError(null);
    if (!/\.(csv|txt)$/i.test(file.name) && file.type !== "text/csv") return setError("Please choose a .csv file. In Excel or Google Sheets use File → Download/Save as → CSV.");
    if (file.size > MAX_BYTES) return setError("That file is larger than 5 MB. Split it into smaller files.");
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: "greedy",
      transformHeader: (h) => h.trim(),
      complete: (res) => {
        const headers = (res.meta.fields ?? []).filter(Boolean);
        if (headers.length === 0 || res.data.length === 0) return setError("We couldn't find any rows in that file. Make sure the first row has column names.");
        if (res.data.length > MAX_ROWS) return setError(`That file has ${res.data.length.toLocaleString("en-IN")} rows. Import up to ${MAX_ROWS.toLocaleString("en-IN")} at a time.`);
        setParsed({ fileName: file.name, headers, rows: res.data });
        setMapping(guessMapping(headers, customFields));
        setStep("map");
      },
      error: () => setError("We couldn't read that file. Is it a valid CSV?"),
    });
  }

  const mapped = new Set(mapping.filter(Boolean));
  const hasIdentity = ["fullName", "firstName", "lastName", "email", "phone"].some((t) => mapped.has(t as Target));

  async function runImport() {
    if (!parsed) return;
    setStep("importing");
    setProgress(0);
    const rows: ImportRow[] = parsed.rows.map((r, i) => {
      const row: ImportRow = { line: i + 2, custom: {} }; // +2: header is line 1
      parsed.headers.forEach((h, col) => {
        const target = mapping[col];
        const value = (r[h] ?? "").trim();
        if (!target || !value) return;
        if (target.startsWith("cf:")) row.custom![target.slice(3)] = value;
        else (row as Record<string, unknown>)[target] = value;
      });
      return row;
    });

    const total: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
    for (let i = 0; i < rows.length; i += BATCH) {
      const res = await importBatchAction(subAccountId, rows.slice(i, i + BATCH), {
        onDuplicate,
        addTags: extraTag.trim() ? [extraTag.trim()] : [],
      });
      if (!res.ok) {
        total.errors.push({ line: rows[i]!.line, message: `Rows ${rows[i]!.line}–${rows[Math.min(i + BATCH, rows.length) - 1]!.line} weren't imported: ${res.error}` });
      } else {
        total.created += res.result.created;
        total.updated += res.result.updated;
        total.skipped += res.result.skipped;
        total.errors.push(...res.result.errors);
      }
      setProgress(Math.min(rows.length, i + BATCH) / rows.length);
    }
    setResult(total);
    setStep("done");
  }

  function errorReport() {
    if (!parsed || !result) return;
    const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [["Row", "Problem", ...parsed.headers].map(esc).join(",")];
    for (const e of result.errors) {
      const original = parsed.rows[e.line - 2] ?? {};
      lines.push([String(e.line), e.message, ...parsed.headers.map((h) => original[h] ?? "")].map(esc).join(","));
    }
    download("import-problems.csv", lines.join("\r\n"));
  }

  if (step === "upload") {
    return (
      <Card>
        <CardBody>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files[0];
              if (f) readFile(f);
            }}
            className={cn(
              "flex w-full flex-col items-center rounded-xl border-2 border-dashed px-6 py-14 text-center transition",
              dragging ? "border-brand bg-brand-soft" : "border-line-strong hover:border-brand/60 hover:bg-surface-muted/50",
            )}
          >
            <span className="flex size-12 items-center justify-center rounded-full bg-brand-soft text-brand">
              <Upload className="size-5" />
            </span>
            <span className="mt-4 font-medium text-ink">Drop a CSV file here, or click to choose</span>
            <span className="mt-1 text-sm text-muted">Up to 20,000 rows · From Excel or Google Sheets, save as CSV first</span>
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            aria-label="CSV file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) readFile(f);
              e.target.value = "";
            }}
          />
          {error ? (
            <p role="alert" className="mt-4 flex gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}
            </p>
          ) : null}
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" size="sm" onClick={() => download("contacts-template.csv", SAMPLE_CSV)}>
              <Download /> Download a sample file
            </Button>
          </div>
        </CardBody>
      </Card>
    );
  }

  if (step === "map" && parsed) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <FileSpreadsheet className="size-4 text-muted" /> {parsed.fileName}
              </span>
            }
            description={`${parsed.rows.length.toLocaleString("en-IN")} rows found. Match each column to a contact field.`}
            actions={
              <Button variant="ghost" size="sm" onClick={() => setStep("upload")}>
                Choose another file
              </Button>
            }
          />
          <div className="divide-y divide-line">
            {parsed.headers.map((h, col) => {
              const samples = parsed.rows
                .map((r) => (r[h] ?? "").trim())
                .filter(Boolean)
                .slice(0, 3);
              return (
                <div key={`${h}-${col}`} className="grid gap-3 px-5 py-3 sm:grid-cols-[1fr_220px] sm:items-center">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{h}</p>
                    <p className="truncate text-xs text-muted">{samples.length ? samples.join(" · ") : "Empty column"}</p>
                  </div>
                  <Select
                    aria-label={`Field for column ${h}`}
                    value={mapping[col] ?? ""}
                    onChange={(e) => {
                      const value = e.target.value as Target;
                      setMapping((m) => m.map((t, i) => (i === col ? value : t === value && value ? "" : t)));
                    }}
                    className={mapping[col] ? "border-brand/40" : "text-muted"}
                  >
                    <option value="">Don't import</option>
                    {targets.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <CardHeader title="Options" />
          <CardBody className="space-y-5">
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-ink">When an email or phone number already exists</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ["skip", "Skip that row", "Keep the existing contact as it is."],
                    ["update", "Update the contact", "Fill in new details and add tags. Never erases existing data."],
                  ] as const
                ).map(([value, title, desc]) => (
                  <label
                    key={value}
                    className={cn(
                      "flex cursor-pointer gap-3 rounded-lg border p-3 text-sm",
                      onDuplicate === value ? "border-brand bg-brand-soft/50" : "border-line hover:bg-surface-muted/50",
                    )}
                  >
                    <input type="radio" name="dup" value={value} checked={onDuplicate === value} onChange={() => setOnDuplicate(value)} className="mt-0.5 accent-[var(--brand)]" />
                    <span>
                      <span className="block font-medium text-ink">{title}</span>
                      <span className="text-muted">{desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="max-w-sm">
              <Label htmlFor="extra-tag" hint="optional">
                Tag everyone in this import
              </Label>
              <Input id="extra-tag" value={extraTag} onChange={(e) => setExtraTag(e.target.value)} maxLength={50} />
              <p className="mt-1 text-xs text-muted">Makes it easy to find, follow up with, or undo this batch later.</p>
            </div>
          </CardBody>
        </Card>

        <div className="flex flex-wrap items-center justify-end gap-3">
          {!hasIdentity ? <p className="text-sm text-danger">Match at least a name, email or phone column.</p> : null}
          <Button onClick={runImport} disabled={!hasIdentity}>
            Import {parsed.rows.length.toLocaleString("en-IN")} {parsed.rows.length === 1 ? "row" : "rows"}
          </Button>
        </div>
      </div>
    );
  }

  if (step === "importing") {
    return (
      <Card>
        <CardBody className="py-12 text-center">
          <Loader2 className="mx-auto size-6 animate-spin text-brand" />
          <p className="mt-4 font-medium text-ink">Importing… {Math.round(progress * 100)}%</p>
          <div className="mx-auto mt-4 h-2 max-w-sm overflow-hidden rounded-full bg-surface-muted">
            <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${progress * 100}%` }} />
          </div>
          <p className="mt-3 text-sm text-muted">Keep this page open until it finishes.</p>
        </CardBody>
      </Card>
    );
  }

  if (step === "done" && result) {
    const stats = [
      ["Added", result.created, "success"],
      ["Updated", result.updated, "brand"],
      ["Skipped", result.skipped, "neutral"],
      ["Problems", result.errors.length, result.errors.length ? "danger" : "neutral"],
    ] as const;
    return (
      <div className="space-y-6">
        <Card>
          <CardBody className="text-center">
            <CheckCircle2 className="mx-auto size-8 text-success" />
            <h2 className="mt-3 text-lg font-semibold text-ink">Import finished</h2>
            <div className="mx-auto mt-6 grid max-w-xl grid-cols-2 gap-3 sm:grid-cols-4">
              {stats.map(([label, n, tone]) => (
                <div key={label} className="rounded-lg border border-line p-3">
                  <p className="text-2xl font-semibold text-ink tabular-nums">{n.toLocaleString("en-IN")}</p>
                  <Badge tone={tone} className="mt-1">
                    {label}
                  </Badge>
                </div>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <Link href={`/s/${subAccountId}/contacts${extraTag.trim() ? `?tag=${encodeURIComponent(extraTag.trim())}` : ""}`} className={buttonClass("primary")}>
                View imported contacts
              </Link>
              <Button
                variant="secondary"
                onClick={() => {
                  setParsed(null);
                  setResult(null);
                  setStep("upload");
                }}
              >
                Import another file
              </Button>
            </div>
          </CardBody>
        </Card>
        {result.errors.length ? (
          <Card>
            <CardHeader
              title={`${result.errors.length} ${result.errors.length === 1 ? "row needs" : "rows need"} attention`}
              description="These rows weren't imported. Fix them in your spreadsheet and import just those rows again."
              actions={
                <Button variant="secondary" size="sm" onClick={errorReport}>
                  <Download /> Download problem rows
                </Button>
              }
            />
            <ul className="max-h-80 divide-y divide-line overflow-y-auto text-sm">
              {result.errors.slice(0, 100).map((e, i) => (
                <li key={`${e.line}-${i}`} className="flex gap-3 px-5 py-2.5">
                  <span className="w-16 shrink-0 text-muted tabular-nums">Row {e.line}</span>
                  <span className="text-ink">{e.message}</span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    );
  }
  return null;
}
