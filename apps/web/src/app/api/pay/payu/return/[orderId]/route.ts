import { confirmPayuReturn } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";

export const dynamic = "force-dynamic";

/**
 * PayU posts the result here (surl and furl) after the buyer pays or gives up. It's a cross-site form post with no
 * session: the reverse hash (checked with the client's salt) must match this order, and PayU's Verify Payment API must
 * say "success" before the order is marked paid. The buyer then goes to the thank-you page, which asks PayU again.
 */
export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const origin = await requestOrigin();
  // Bought from the member portal: the return page sends them back there (it checks the account).
  const portal = new URL(request.url).searchParams.get("back") ?? "";
  const portalQuery = /^\/learn\/[0-9a-f-]{36}(\/[A-Za-z0-9_-]+)*$/i.test(portal) ? `&back=${encodeURIComponent(portal)}` : "";
  let back = `${origin}/pay/return?order=${encodeURIComponent(orderId)}${portalQuery}`;
  const raw = await request.text();
  if (raw.length > 50_000) return new Response("Too large", { status: 413 });
  const fields = Object.fromEntries(new URLSearchParams(raw));
  try {
    const ok = await withService(getDatabase(), (tx) => confirmPayuReturn(tx, orderId, fields, fetch, inviteOnboardedOwner(tx)));
    if (!ok) console.warn("payu return: hash didn't check out", orderId);
    // A checked reply that says failed or cancelled: the return page shows the "payment failed" step (only which page;
    // the order is still checked with PayU there).
    else if (fields.status && fields.status !== "success") back += "&failed=1";
  } catch (error) {
    console.error("payu return failed", (error as { name?: string })?.name ?? "error");
  }
  return Response.redirect(back, 303);
}
