"use client";

import { Check, ExternalLink, Link2 } from "lucide-react";
import { useState } from "react";
import { QrButton } from "@/components/qr-code";
import { buttonClass } from "@/components/ui";

/** A product's checkout link in its table row: copy it, open it, or get its QR code, in one compact line. */
export function CheckoutLinkCell({ url, name }: { url: string; name: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1 whitespace-nowrap">
      <button
        type="button"
        aria-label={`Copy the checkout link for ${name}`}
        className={buttonClass("secondary", "sm")}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? <Check className="text-success" /> : <Link2 />} {copied ? "Copied" : "Copy link"}
      </button>
      <a href={url} target="_blank" rel="noreferrer" aria-label={`Open the checkout for ${name}`} title="Open the checkout" className={buttonClass("ghost", "sm")}>
        <ExternalLink />
      </a>
      <QrButton url={url} name={name} iconOnly className={buttonClass("ghost", "sm")} />
    </div>
  );
}
