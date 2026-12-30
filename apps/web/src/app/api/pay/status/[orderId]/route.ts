import { confirmOrder, orderIsPaid } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";
import { tooManyFor } from "@/lib/started-payment";

export const dynamic = "force-dynamic";

/**
 * Whether an order was paid, asked when its pop-up closes (a UPI payment approved in another app as the buyer closed it).
 * Asks the gateway and records the payment like the return page does. PayPal: takes the payment the buyer approved. Says only yes or no, and
 * whether PayPal refused the card.
 */
export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  if (tooManyFor(`status:${orderId}`, request.headers, 30)) return Response.json({ error: "Too many attempts." }, { status: 429 });
  const r = await withService(getDatabase(), (tx) => confirmOrder(tx, orderId, fetch, inviteOnboardedOwner(tx))).catch((error) => {
    console.error("payment status failed", (error as { name?: string })?.name ?? "error");
    return null;
  });
  return Response.json({ paid: r?.status === "paid", ...(r?.declined ? { declined: true } : {}) }, { headers: { "cache-control": "no-store" } });
}

/** The same from our own records, without asking the gateway: a checkout opened again decides whether to fill in what was typed. */
export async function GET(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  if (tooManyFor(`status:${orderId}`, request.headers, 30)) return Response.json({ error: "Too many attempts." }, { status: 429 });
  const paid = await withService(getDatabase(), (tx) => orderIsPaid(tx, orderId)).catch(() => false);
  return Response.json({ paid }, { headers: { "cache-control": "no-store" } });
}
