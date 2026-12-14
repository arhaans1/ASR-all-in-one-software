"use client";

import type { DealImportResult, DealImportRow } from "@asr/core";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import Papa from "papaparse";
import { useRef, useState } from "react";
import { Badge, Button, buttonClass, Card, CardBody, CardHeader, cn, Input, Label, Select } from "@/components/ui";
import { importDealsBatchAction } from "../actions";
import { DEAL_SAMPLE_CSV, DEAL_TARGETS, guessDealMapping, type DealTarget } from "./mapping";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 20_000;
const BATCH = 500;

type Parsed = { fileName: string; headers: string[]; rows: Record<string, string>[] };
type Step = "upload" | "map" | "importing" | "done";
type Pipeline = { id: string; name: string; stages: string[] };

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

export function DealImportWizard({
  subAccountId,
  pipelines,
  initialPipelineId,
  customFields,
  canAddContacts,
}: {
  subAccountId: string;
  pipelines: Pipeline[];
  initialPipelineId: string;
  customFields: { key: string; label: string }[];
  canAddContacts: boolean;
}) {
  const [step, setStep] = useState<Step>("upload");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<DealTarget[]>([]);
  const [pipelineId, setPipelineId] = useState(initialPipelineId);
  const [onDuplicate, setOnDuplicate] = useState<"skip" | "update">("skip");
  const [createContacts, setCreateContacts] = useState(canAddContacts);
  const [contactTag, setContactTag] = useState(`deal-import-${new Date().toLocaleDateString("en-CA")}`);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<DealImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const pipeline = pipelines.find((p) => p.id === pipelineId) ?? pipelines[0]!;
  const targets = [...DEAL_TARGETS, ...customFields.map((f) => ({ value: `cf:${f.key}` as DealTarget, label: `${f.label} (deal field)` }))];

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
        setMapping(guessDealMapping(headers, customFields));
        setStep("map");
      },
      error: () => setError("We couldn't read that file. Is it a valid CSV?"),
    });
  }

  const mapped = new Set(mapping.filter(Boolean));
  const hasContact = ["email", "phone", "fullName", "firstName", "lastName"].some((t) => mapped.has(t as DealTarget));

  async function runImport() {
    if (!parsed) return;
    setStep("importing");
    setProgress(0);
    const rows: DealImportRow[] = parsed.rows.map((r, i) => {
      const row: DealImportRow = { line: i + 2, custom: {} }; // +2: the header is line 1
      parsed.headers.forEach((h, col) => {
        const target = mapping[col];
        const value = (r[h] ?? "").trim();
        if (!target || !value) return;
        if (target.startsWith("cf:")) row.custom![target.slice(3)] = value;
        else (row as Record<string, unknown>)[target] = value;
      });
      return row;
    });

    const total: DealImportResult = { created: 0, updated: 0, skipped: 0, contactsCreated: 0, errors: [] };
    for (let i = 0; i < rows.length; i += BATCH) {
      const res = await importDealsBatchAction(subAccountId, rows.slice(i, i + BATCH), {
        pipelineId: pipeline.id,
        onDuplicate,
        createContacts,
        addTags: createContacts && contactTag.trim() ? [contactTag.trim()] : [],
      });
      if (!res.ok) {
        total.errors.push({ line: rows[i]!.line, message: `Rows ${rows[i]!.line}–${rows[Math.min(i + BATCH, rows.length) - 1]!.line} weren't imported: ${res.error}` });
      } else {
        total.created += res.result.created;
        total.updated += res.result.updated;
        total.skipped += res.result.skipped;
        total.contactsCreated += res.result.contactsCreated;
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
    download("deal-import-problems.csv", lines.join("\r\n"));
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
            <span className="mt-1 text-sm text-muted">Up to 20,000 rows · One deal per row, with the contact's email or phone</span>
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
            <Button variant="ghost" size="sm" onClick={() => download("deals-template.csv", DEAL_SAMPLE_CSV)}>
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
            description={`${parsed.rows.length.toLocaleString("en-IN")} rows found. Match each column to a deal or contact field.`}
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
                      const value = e.target.value as DealTarget;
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
            <div className="max-w-sm">
              <Label htmlFor="deal-pipeline">Pipeline</Label>
              <Select id="deal-pipeline" value={pipeline.id} onChange={(e) => setPipelineId(e.target.value)}>
                {pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted" data-deal-import-stages>
                Stages: {pipeline.stages.join(", ") || "none yet"}. Rows without a stage go to {pipeline.stages[0] ?? "the first stage"}.
              </p>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-ink">When the contact already has a deal with the same name in this pipeline</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ["skip", "Skip that row", "Keep the existing deal as it is."],
                    ["update", "Update the deal", "Change its stage, status, value and fields to what the file says. Empty cells change nothing."],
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
            <div>
              <label className={cn("flex items-start gap-2 text-sm", !canAddContacts && "opacity-60")}>
                <input
                  type="checkbox"
                  checked={createContacts}
                  disabled={!canAddContacts}
                  onChange={(e) => setCreateContacts(e.target.checked)}
                  className="mt-0.5 accent-[var(--brand)]"
                />
                <span>
                  <span className="block font-medium text-ink">Add contacts that don't exist yet</span>
                  <span className="text-muted">
                    {canAddContacts
                      ? "Deals find their contact by email, then by phone. Otherwise the row adds a new contact."
                      : "You can't import contacts, so rows need the email or phone of an existing contact."}
                  </span>
                </span>
              </label>
              {createContacts ? (
                <div className="mt-3 max-w-sm pl-6">
                  <Label htmlFor="contact-tag" hint="optional">
                    Tag the contacts this adds
                  </Label>
                  <Input id="contact-tag" value={contactTag} onChange={(e) => setContactTag(e.target.value)} maxLength={50} />
                </div>
              ) : null}
            </div>
          </CardBody>
        </Card>

        <div className="flex flex-wrap items-center justify-end gap-3">
          {!hasContact ? <p className="text-sm text-danger">Match the contact's email, phone or name column.</p> : null}
          <Button onClick={runImport} disabled={!hasContact}>
            Import {parsed.rows.length.toLocaleString("en-IN")} {parsed.rows.length === 1 ? "deal" : "deals"}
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
      ["Deals added", result.created, "success"],
      ["Deals updated", result.updated, "brand"],
      ["Skipped", result.skipped, "neutral"],
      ["Contacts added", result.contactsCreated, "neutral"],
      ["Problems", result.errors.length, result.errors.length ? "danger" : "neutral"],
    ] as const;
    return (
      <div className="space-y-6">
        <Card>
          <CardBody className="text-center">
            <CheckCircle2 className="mx-auto size-8 text-success" />
            <h2 className="mt-3 text-lg font-semibold text-ink">Import finished</h2>
            <div className="mx-auto mt-6 grid max-w-2xl grid-cols-2 gap-3 sm:grid-cols-5" data-deal-import-result>
              {stats.map(([label, n, tone]) => (
                <div key={label} className="rounded-lg border border-line p-3" data-stat={label}>
                  <p className="text-2xl font-semibold text-ink tabular-nums">{n.toLocaleString("en-IN")}</p>
                  <Badge tone={tone} className="mt-1">
                    {label}
                  </Badge>
                </div>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <Link href={`/s/${subAccountId}/opportunities?pipeline=${pipeline.id}`} className={buttonClass("primary")}>
                Open {pipeline.name}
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
            <ul className="max-h-80 divide-y divide-line overflow-y-auto text-sm" data-deal-import-errors>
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
