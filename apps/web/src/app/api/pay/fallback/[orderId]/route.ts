import { orderAccount, orderFallback, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";
import { buyerPage, tooManyFor } from "@/lib/started-payment";

export const dynamic = "force-dynamic";

const message = (text: string, status: number) =>
  new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Payment</title><p style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px">${text}</p></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });

/**
 * The fallback of a checkout pop-up (docs/PAYMENTS.md "Checkout pop-ups"): the gateway's own payment page for this order,
 * made the first time it's needed. An order that was paid after all goes to the return page.
 */
export async function GET(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  if (tooManyFor(`fallback:${orderId}`, request.headers, 20)) return message("Too many attempts. Please try again in a few minutes.", 429);
  const q = new URL(request.url).searchParams;
  try {
    const origin = await requestOrigin();
    const sub = await withService(getDatabase(), (tx) => orderAccount(tx, orderId));
    if (!sub) return message("This payment link isn't valid.", 404);
    const cancelUrl = await buyerPage(q.get("page"), sub, request.headers);
    const url = await withService(getDatabase(), (tx) => orderFallback(tx, orderId, origin, { back: q.get("back"), cancelUrl, afterPaid: inviteOnboardedOwner(tx) }));
    if (!url) return message("This payment link has expired. Go back and start the checkout again.", 410);
    return new Response(null, { status: 303, headers: { location: url, "cache-control": "no-store" } });
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("payment fallback failed", (error as { name?: string })?.name ?? "error");
    return message("The payment page couldn't be opened. Please go back and try again in a minute.", 502);
  }
}
