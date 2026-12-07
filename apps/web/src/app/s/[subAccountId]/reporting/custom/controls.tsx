"use client";

import { Check, Link2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Input, Label, Select } from "@/components/ui";

type Option = { key: string; label: string };

/**
 * The report's choices as a plain GET form (works without JavaScript via "Show"); with JavaScript a changed menu
 * reloads the report at once. The server checks every value and falls back to defaults.
 */
export function ReportControls({
  sources,
  measures,
  groups,
  ranges,
  value,
}: {
  sources: Option[];
  measures: Option[];
  groups: (Option & { kind: "date" | "category" })[];
  ranges: Option[];
  value: { source: string; measure: string; by: string; days: string; tag: string };
}) {
  const form = useRef<HTMLFormElement>(null);
  const submit = () => form.current?.requestSubmit();
  const field = "min-w-0";
  return (
    <form ref={form} method="get" className="mb-6 grid grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap" data-custom-report-controls="">
      <div className={field}>
        <Label htmlFor="cr-source">Data</Label>
        <Select id="cr-source" name="source" defaultValue={value.source} onChange={submit} className="sm:w-52">
          {sources.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
      </div>
      <div className={field}>
        <Label htmlFor="cr-measure">Measure</Label>
        <Select id="cr-measure" name="measure" defaultValue={value.measure} onChange={submit} className="sm:w-36" key={`m-${value.source}`}>
          {measures.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
      </div>
      <div className={field}>
        <Label htmlFor="cr-by">Group by</Label>
        <Select id="cr-by" name="by" defaultValue={value.by} onChange={submit} className="sm:w-40" key={`b-${value.source}`}>
          <optgroup label="Date">
            {groups.filter((g) => g.kind === "date").map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </optgroup>
          <optgroup label="Field">
            {groups.filter((g) => g.kind === "category").map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </optgroup>
        </Select>
      </div>
      <div className={field}>
        <Label htmlFor="cr-days">Range</Label>
        <Select id="cr-days" name="days" defaultValue={value.days} onChange={submit} className="sm:w-40">
          {ranges.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
      </div>
      <div className={field}>
        <Label htmlFor="cr-tag">Contacts tagged</Label>
        <Input id="cr-tag" name="tag" defaultValue={value.tag} placeholder="Any tag" maxLength={100} className="sm:w-36" />
      </div>
      <Button type="submit" variant="secondary">Show</Button>
    </form>
  );
}

/** Copies the report's link (its choices are all in the URL). */
export function CopyReportLink({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      data-copy-report-link=""
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? <Check /> : <Link2 />}
      {copied ? "Copied" : "Copy link"}
    </Button>
  );
}
