"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { QrButton } from "@/components/qr-code";

export type ShareRow = { kind: "course" | "group" | "event"; id: string; name: string; url: string; note: string | null };

const KIND = { course: "Course", group: "Group", event: "Event" } as const;

/**
 * The Overview's "Share links" (docs/COURSES.md "Share links"): a link and QR code for each published course, live group
 * and upcoming event. Someone who opens one signed out signs in and lands on it.
 */
export function ShareLinks({ rows }: { rows: ShareRow[] }) {
  return (
    <ul className="divide-y divide-line" data-testid="share-links">
      {rows.map((r) => (
        <li key={`${r.kind}-${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm" data-share-link={r.kind}>
          <span className="w-14 shrink-0 text-xs font-medium text-muted">{KIND[r.kind]}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-ink">{r.name}</p>
            {r.note ? <p className="truncate text-xs text-muted">{r.note}</p> : null}
          </div>
          <CopyButton url={r.url} name={`${KIND[r.kind]}: ${r.name}`} />
          <QrButton url={r.url} name={`${KIND[r.kind]}: ${r.name}`} iconOnly className="border border-line px-2 py-1 hover:bg-surface-muted" />
        </li>
      ))}
    </ul>
  );
}

function CopyButton({ url, name }: { url: string; name: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Copy link to "${name}"`}
      title={url}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      className="inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-muted hover:bg-surface-muted hover:text-ink"
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy link"}
    </button>
  );
}
