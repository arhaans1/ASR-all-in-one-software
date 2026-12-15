import type { ProviderKey } from "@asr/core";
import { RazorpayLogo, StripeLogo } from "@/components/brand-logos";

/** Short marks for gateways we have no licensed vector logo for yet: a plain lettermark, never a redrawn logo. */
const LETTERMARK: Partial<Record<ProviderKey, string>> = { payu: "PayU", cashfree: "CF", instamojo: "IM" };

/**
 * The gateway's mark on its Connect Gateway card (decorative: the card's heading names the gateway). Razorpay sits on
 * a white tile so its navy stays readable in dark mode; Stripe's mark is its own tile.
 */
export function GatewayLogo({ provider }: { provider: ProviderKey }) {
  if (provider === "stripe") return <StripeLogo className="size-11 shrink-0 rounded-xl" />;
  if (provider === "razorpay") {
    return (
      <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white ring-1 ring-line">
        <RazorpayLogo className="size-6" />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-logo={provider}
      className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-muted text-[13px] font-semibold tracking-tight text-ink ring-1 ring-line"
    >
      {LETTERMARK[provider] ?? provider.slice(0, 2).toUpperCase()}
    </span>
  );
}
