import type { ProviderKey } from "@asr/core";
import { RazorpayLogo, StripeLogo } from "@/components/brand-logos";

/**
 * Official marks we serve ourselves (apps/web/public/brand/gateways): PayU's logo (payu.in), Cashfree's mark (from
 * cashfree.com's logo, wordmark removed), Instamojo's app icon (instamojo.com) and PayPal's
 * mark (from PayPal's own @paypal/sdk-logos package, its card frame removed). Never recoloured or redrawn.
 */
const LOGO_FILES: Partial<Record<ProviderKey, string>> = {
  payu: "/brand/gateways/payu.svg",
  cashfree: "/brand/gateways/cashfree.svg",
  instamojo: "/brand/gateways/instamojo.png",
  paypal: "/brand/gateways/paypal.svg",
};

const TILE = "flex size-11 shrink-0 items-center justify-center rounded-xl bg-white ring-1 ring-line";

/**
 * The gateway's mark on its Connect Gateway card (decorative: the card's heading names the gateway). Stripe's mark is
 * its own blurple tile; the others sit on a white tile in both themes, so dark ink in their logos stays readable.
 */
export function GatewayLogo({ provider }: { provider: ProviderKey }) {
  if (provider === "stripe") return <StripeLogo className="size-11 shrink-0 rounded-xl" />;
  if (provider === "razorpay") {
    return (
      <span aria-hidden className={TILE}>
        <RazorpayLogo className="size-6" />
      </span>
    );
  }
  const src = LOGO_FILES[provider];
  return (
    <span aria-hidden className={TILE} data-logo={provider}>
      {src ? (
        <img src={src} alt="" width={32} height={32} decoding="async" className={provider === "payu" ? "h-auto w-8" : provider === "cashfree" ? "h-auto w-7" : "size-7 object-contain"} />
      ) : (
        <span className="text-[13px] font-semibold text-neutral-700">{provider.slice(0, 2).toUpperCase()}</span>
      )}
    </span>
  );
}
