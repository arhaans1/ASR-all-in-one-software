"use client";

import type { SocialImportResult, SocialImportRow } from "@asr/core";
import { AlertTriangle, CheckCircle2, Download, Loader2, Upload } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import Papa from "papaparse";
import { useState } from "react";
import { Button, buttonClass, Card, CardBody, Label, Select } from "@/components/ui";
import { importSocialPostsAction } from "../actions";

/** Same as SOCIAL_IMPORT_MAX_ROWS in @asr/core (the server checks it). */
const MAX_ROWS = 100;
const SAMPLE = 'Date,Time,Text,First comment,Image\n2026-12-25,10:00,"Merry Christmas from all of us! 🎄",,christmas.jpg\n26/12/2026,6:30 pm,"Our year-end offer starts today. Book now: https://example.com/offer","Link in bio too",\n';

const COLUMNS: Record<keyof SocialImportRow, string[]> = {
  date: ["date", "day", "publish date"],
  time: ["time", "publish time"],
  text: ["text", "post", "caption", "message", "content", "body"],
  firstComment: ["first comment", "first_comment", "comment"],
  media: ["image", "images", "media", "photo", "picture", "video", "image url", "media url"],
};

function download() {
  const url = URL.createObjectURL(new Blob([`﻿${SAMPLE}`], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "social-posts-sample.csv" });
  a.click();
  URL.revokeObjectURL(url);
}

/** The CSV's rows as posts: columns found by name, ignoring case ("Date", "Time", "Text", "First comment", "Image"). */
function toRows(headers: string[], data: Record<string, string>[]): SocialImportRow[] {
  const find = (names: string[]) => headers.find((h) => names.includes(h.trim().toLowerCase()));
  const col = { date: find(COLUMNS.date), time: find(COLUMNS.time), text: find(COLUMNS.text), firstComment: find(COLUMNS.firstComment), media: find(COLUMNS.media) };
  return data.map((r) => ({
    date: (col.date && r[col.date]) || "",
    time: (col.time && r[col.time]) || "",
    text: (col.text && r[col.text]) || "",
    firstComment: (col.firstComment && r[col.firstComment]) || null,
    media: (col.media && r[col.media]) || null,
  }));
}

export function SocialImport({
  subAccountId,
  accounts,
  canSchedule,
  requireApproval,
  timezone,
}: {
  subAccountId: string;
  accounts: { id: string; name: string; platform: string }[];
  canSchedule: boolean;
  requireApproval: boolean;
  timezone: string;
}) {
  const [rows, setRows] = useState<SocialImportRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>(accounts.map((a) => a.id));
  const actions = [
    { value: "draft", label: "Drafts (schedule them later)" },
    ...(requireApproval ? [{ value: "approval", label: "Send for approval" }] : []),
    ...(canSchedule ? [{ value: "schedule", label: "Schedule them for their date and time" }] : []),
  ] as const;
  const [action, setAction] = useState<"draft" | "approval" | "schedule">("draft");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SocialImportResult | null>(null);

  function readFile(file: File) {
    setError(null);
    setResult(null);
    if (!/\.(csv|txt)$/i.test(file.name) && file.type !== "text/csv") return setError("Please choose a .csv file. In Excel or Google Sheets use File → Download/Save as → CSV.");
    if (file.size > 1024 * 1024) return setError("That file is larger than 1 MB.");
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: "greedy",
      complete: (res) => {
        const headers = (res.meta.fields ?? []).filter(Boolean);
        if (!headers.some((h) => COLUMNS.text.includes(h.trim().toLowerCase()))) return setError('We couldn\'t find a "Text" column. The first row needs the column names: Date, Time, Text, First comment, Image.');
        if (!res.data.length) return setError("We couldn't find any posts in that file.");
        if (res.data.length > MAX_ROWS) return setError(`That file has ${res.data.length} posts. Upload up to ${MAX_ROWS} at a time.`);
        setFileName(file.name);
        setRows(toRows(headers, res.data));
      },
      error: () => setError("We couldn't read that file. Is it a valid CSV?"),
    });
  }

  async function submit() {
    if (!rows) return;
    setBusy(true);
    setError(null);
    const r = await importSocialPostsAction(subAccountId, rows, picked, action);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setResult(r.data);
  }

  return (
    <Card>
      <CardBody className="space-y-5">
        <div className="space-y-2 text-sm text-muted">
          <p>
            One row per post, with the columns <strong className="text-ink">Date</strong>, <strong className="text-ink">Time</strong>, <strong className="text-ink">Text</strong> and (optional){" "}
            <strong className="text-ink">First comment</strong> and <strong className="text-ink">Image</strong>. Dates like 2026-12-25 or 25/12/2026, times like 18:30 or 6:30 pm, in the
            account&apos;s time zone ({timezone}). Rows without a date become drafts. For pictures and videos, upload them to the Library first and put their file names (or links)
            in the Image column, separated by ; (Instagram needs one).
          </p>
          <button type="button" onClick={download} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
            <Download className="size-4" /> Download a sample file
          </button>
        </div>

        <div>
          <Label htmlFor="social-csv">CSV file</Label>
          <input
            id="social-csv"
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
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-danger/10 p-3 text-sm text-danger">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}
          </p>
        ) : null}

        {rows && !result ? (
          <>
            <div>
              <p className="mb-2 text-sm font-medium text-ink">
                {rows.length} {rows.length === 1 ? "post" : "posts"} in {fileName}
              </p>
              <div className="max-h-72 overflow-auto rounded-lg border border-line">
                <table className="w-full text-left text-sm">
                  <thead className="bg-surface-muted text-xs text-muted">
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Time</th>
                      <th className="px-3 py-2">Text</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i} className="border-t border-line">
                        <td className="px-3 py-2 text-muted">{i + 2}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{r.date || "—"}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{r.time || "—"}</td>
                        <td className="max-w-md truncate px-3 py-2">{r.text}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink">Post to</legend>
              {accounts.length ? (
                accounts.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand"
                      checked={picked.includes(a.id)}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))}
                    />
                    {a.name} ({a.platform === "instagram" ? "Instagram" : "Facebook"})
                  </label>
                ))
              ) : (
                <p className="text-sm text-muted">No accounts are connected yet, so the posts are saved as drafts.</p>
              )}
            </fieldset>

            <div className="max-w-sm">
              <Label htmlFor="social-import-action">Add them as</Label>
              <Select id="social-import-action" value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
                {actions.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </div>

            <Button type="button" onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Upload />} Add {rows.length} {rows.length === 1 ? "post" : "posts"}
            </Button>
          </>
        ) : null}

        {result ? (
          <div className="space-y-3" role="status">
            <p className="flex items-center gap-2 text-sm font-medium text-ink">
              <CheckCircle2 className="size-4 text-success" /> Added {result.created} {result.created === 1 ? "post" : "posts"}.
              {result.problems.length ? ` ${result.problems.length} ${result.problems.length === 1 ? "row was" : "rows were"} skipped:` : ""}
            </p>
            {result.problems.length ? (
              <ul className="space-y-1 text-sm text-danger">
                {result.problems.map((p) => (
                  <li key={p.row}>
                    Row {p.row}: {p.message}
                  </li>
                ))}
              </ul>
            ) : null}
            <Link href={`/s/${subAccountId}/social?view=list`} className={buttonClass("secondary", "sm")}>
              See them in the planner
            </Link>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
