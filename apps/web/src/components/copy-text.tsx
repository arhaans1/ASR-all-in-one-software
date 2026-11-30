"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** Small monospace token with a copy button (e.g. a merge tag). */
export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-surface-muted px-1.5 py-0.5 font-mono text-xs text-muted hover:text-ink"
      title="Copy merge tag"
    >
      {text}
      {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
    </button>
  );
}
