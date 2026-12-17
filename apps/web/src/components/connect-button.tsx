"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { buttonClass, cn } from "@/components/ui";
import { CALENDAR_LOGOS, FacebookLogo, GoogleCalendarLogo, MicrosoftLogo, RazorpayLogo, WhatsAppLogo, YouTubeLogo, ZoomLogo } from "./brand-logos";

const LOGOS = { google: GoogleCalendarLogo, microsoft: MicrosoftLogo, zoom: ZoomLogo, youtube: YouTubeLogo, facebook: FacebookLogo, whatsapp: WhatsAppLogo, razorpay: RazorpayLogo } as const;
export type ConnectBrand = keyof typeof LOGOS;
export { CALENDAR_LOGOS };

/**
 * A "Connect X" link to a provider's approval screen: the app's standard primary button (as "Save password"), with the
 * brand's own logo on a small white chip so its colours stay clear on the dark (or, in dark mode, near-white) button,
 * and "Opening X…" with a spinner the moment it's clicked, so people see the click worked while the provider's page
 * loads. A full page load (not client navigation): the provider is another site.
 */
export function ConnectButton({ href, brand, children, size = "md", provider, className = "" }: { href: string; brand: ConnectBrand; children: ReactNode; size?: "sm" | "md"; provider?: string; className?: string }) {
  const [opening, setOpening] = useState(false);
  // Coming back with the browser's Back button restores the page from cache: reset the spinner.
  useEffect(() => {
    const reset = () => setOpening(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const Logo = LOGOS[brand];
  return (
    <a
      href={href}
      data-connect={brand}
      aria-busy={opening || undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        setOpening(true);
      }}
      className={buttonClass("primary", size, cn("w-fit", opening && "pointer-events-none opacity-80", className))}
    >
      {opening ? (
        <Loader2 className="animate-spin" aria-hidden />
      ) : (
        <span className="-ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-white ring-1 ring-black/10" aria-hidden>
          <Logo className="size-4" />
        </span>
      )}
      <span>{opening ? `Opening ${provider ?? "it"}…` : children}</span>
    </a>
  );
}
