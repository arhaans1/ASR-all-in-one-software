"use client";

import { Download, QrCode } from "lucide-react";
import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";

type Codes = { png: string; svg: string };

/** A file name for the download: "Yoga plan" → "yoga-plan-qr". */
export function qrFileName(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "link"}-qr`;
}

/**
 * A "QR code" button for a share link (forms, funnel pages, payment links, webinars, the course portal). Opens the
 * code for the link, with PNG (print size) and SVG downloads. Made in the browser; nothing is sent anywhere. The QR
 * library is fetched when the dialog first opens, not with the page.
 */
export function QrButton({ url, name, className, iconOnly }: { url: string; name: string; className?: string; iconOnly?: boolean }) {
  const [codes, setCodes] = useState<Codes | null>(null);
  const [failed, setFailed] = useState(false);
  const make = async () => {
    if (codes) return;
    try {
      // The QR library loads only when a code is opened: CopyLink (and so this button) is on many pages' first load.
      const { default: QRCode } = await import("qrcode");
      const opts = { margin: 2, errorCorrectionLevel: "M" as const, color: { dark: "#000000", light: "#ffffff" } };
      const [png, svg] = await Promise.all([QRCode.toDataURL(url, { ...opts, width: 1024 }), QRCode.toString(url, { ...opts, type: "svg" })]);
      setCodes({ png, svg: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
    } catch {
      setFailed(true);
    }
  };
  const file = qrFileName(name);
  return (
    <Dialog
      onOpenChange={(open) => void (open && make())}
      title="QR code"
      description="Print it on flyers, posters or slides. Scanning it opens this link."
      trigger={
        <button
          type="button"
          aria-label={`QR code for "${name}"`}
          title="QR code"
          className={cn("inline-flex items-center gap-1 rounded text-muted hover:text-ink", iconOnly ? "p-1" : "", className)}
        >
          <QrCode className="size-3.5" />
          {iconOnly ? null : "QR code"}
        </button>
      }
    >
      <div className="space-y-4">
        <div className="mx-auto flex aspect-square w-full max-w-64 items-center justify-center rounded-xl border border-line bg-white p-2">
          {codes ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={codes.png} alt={`QR code for ${url}`} data-qr-code="" className="size-full" />
          ) : (
            <span className="text-sm text-[#555]">{failed ? "This link is too long for a QR code." : "Making the code…"}</span>
          )}
        </div>
        <p className="break-all text-center font-mono text-xs text-muted">{url}</p>
        {codes ? (
          <div className="flex justify-center gap-2">
            <a href={codes.png} download={`${file}.png`} className={buttonClass("secondary", "sm")}>
              <Download /> PNG
            </a>
            <a href={codes.svg} download={`${file}.svg`} className={buttonClass("secondary", "sm")}>
              <Download /> SVG
            </a>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
