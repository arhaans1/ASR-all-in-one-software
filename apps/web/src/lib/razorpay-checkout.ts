/**
 * Opens Razorpay Checkout (checkout.razorpay.com/v1/checkout.js) in the browser. Used for
 * subscriptions, where Checkout is what honours `callback_url` + `redirect: true`: Razorpay posts the
 * signed result to our callback, which verifies it and sends the buyer to the thank-you page.
 * Resolves false if the script can't load, so the caller can fall back to the hosted page.
 */
export type RazorpayOptions = Record<string, unknown> & { key: string; subscription_id: string; callback_url: string };

type RazorpayCtor = new (options: Record<string, unknown>) => { open: () => void };

let loading: Promise<RazorpayCtor | null> | null = null;

function loadScript(): Promise<RazorpayCtor | null> {
  const w = window as unknown as { Razorpay?: RazorpayCtor };
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  loading ??= new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.async = true;
    s.onload = () => resolve(w.Razorpay ?? null);
    s.onerror = () => {
      loading = null;
      resolve(null);
    };
    document.head.appendChild(s);
  });
  return loading;
}

export async function openRazorpayCheckout(options: RazorpayOptions, onDismiss?: () => void): Promise<boolean> {
  if (!options.key || !options.subscription_id) return false;
  const Razorpay = await loadScript();
  if (!Razorpay) return false;
  new Razorpay({ ...options, redirect: true, modal: { ondismiss: () => onDismiss?.() } }).open();
  return true;
}
