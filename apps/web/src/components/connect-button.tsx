"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { CALENDAR_LOGOS, FacebookLogo, GoogleCalendarLogo, MicrosoftLogo, RazorpayLogo, WhatsAppLogo, YouTubeLogo, ZoomLogo } from "./brand-logos";

const LOGOS = { google: GoogleCalendarLogo, microsoft: MicrosoftLogo, zoom: ZoomLogo, youtube: YouTubeLogo, facebook: FacebookLogo, whatsapp: WhatsAppLogo, razorpay: RazorpayLogo } as const;
export type ConnectBrand = keyof typeof LOGOS;
export { CALENDAR_LOGOS };

/**
 * A "Connect X" link to a provider's approval screen: white button with the brand's own logo (as the brands' sign-in
 * button guidelines ask), and "Opening X…" with a spinner the moment it's clicked, so people see the click worked while
 * the provider's page loads. A full page load (not client navigation): the provider is another site.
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
  // Facebook's guidelines: the "Continue with Facebook" button is Facebook blue with the white logo.
  const fb = brand === "facebook";
  // The others: Google's light sign-in button (white, #747775 outline, #1F1F1F text), with a shadow and a hover / pressed
  // state, so it reads as a button on a white card too. On a dark card the white button stands out by itself.
  const look = fb
    ? "border border-[#1877F2] bg-[#1877F2] text-white shadow-sm hover:bg-[#166FE5] active:bg-[#1464D8]"
    : "border border-[#747775] bg-white text-[#1f1f1f] shadow-sm hover:border-[#5f6368] hover:bg-[#f2f4f7] hover:shadow-md active:bg-[#e8ebf0] active:shadow-xs dark:border-white/30 dark:shadow-black/40 dark:hover:border-white/60";
  return (
    <a
      href={href}
      data-connect={brand}
      aria-busy={opening || undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        setOpening(true);
      }}
      className={`inline-flex w-fit items-center gap-2.5 rounded-lg font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${look} ${size === "sm" ? "h-9 px-3 text-sm" : "h-10 px-4 text-sm"} ${opening ? "pointer-events-none opacity-80" : ""} ${className}`}
    >
      {opening ? <Loader2 className={`size-[18px] animate-spin ${fb ? "text-white" : "text-[#5f6368]"}`} aria-hidden /> : fb ? <FacebookLogo inverse className="size-[18px] shrink-0" /> : <Logo className="size-[18px] shrink-0" />}
      <span>{opening ? `Opening ${provider ?? "it"}…` : children}</span>
    </a>
  );
}
