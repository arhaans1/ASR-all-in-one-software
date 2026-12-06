"use client";

import { useState } from "react";
import { QrButton } from "./qr-code";

/** Shows a link with a copy button (used for invite links, which are only shown once). `qrName` adds a QR code button for share links. */
export function CopyLink({ url, note, label = "Link to copy", qrName }: { url: string; note?: string; label?: string; qrName?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 rounded-md border border-line bg-canvas p-3 text-sm">
      {note ? <p className="mb-2 text-muted">{note}</p> : null}
      <div className="flex gap-2">
        <input readOnly aria-label={label} value={url} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-xs" />
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              setCopied(false);
            }
          }}
          className="rounded border border-line px-3 py-1 text-xs hover:bg-surface"
        >
          {copied ? "Copied" : "Copy"}
        </button>
        {qrName ? <QrButton url={url} name={qrName} iconOnly className="border border-line px-2 hover:bg-surface" /> : null}
      </div>
    </div>
  );
}
