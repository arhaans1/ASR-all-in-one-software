import { orderAccount, portalBack } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";
import { PAY_FAILED_PARAM } from "@/lib/checkout-popup";
import { buyerPage } from "@/lib/started-payment";

export const dynamic = "force-dynamic";

/**
 * Razorpay's pop-up in apps' own browsers (Instagram, Facebook) posts its result here (callback_url with redirect: true).
 * A cross-site form post without a session: nothing is recorded here. A payment goes to the return page, which checks the
 * signature with the client's key secret and the payment with Razorpay; a failed one goes back to the page they paid from.
 */
export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const origin = await requestOrigin();
  const q = new URL(request.url).searchParams;
  const raw = await request.text();
  if (raw.length > 20_000) return new Response("Too large", { status: 413 });
  const form = new URLSearchParams(raw);
  const back = new URL(`${origin}/pay/return`);
  back.searchParams.set("order", orderId);
  const portal = portalBack(q.get("back"));
  if (portal) back.searchParams.set("back", portal);
  if (form.get("razorpay_payment_id") && form.get("razorpay_signature")) {
    for (const k of ["razorpay_payment_id", "razorpay_order_id", "razorpay_signature"]) back.searchParams.set(k, (form.get(k) ?? "").slice(0, 200));
    return Response.redirect(back.toString(), 303);
  }
  const sub = await withService(getDatabase(), (tx) => orderAccount(tx, orderId)).catch(() => null);
  const page = sub ? await buyerPage(q.get("page"), sub, request.headers) : null;
  if (page) {
    const u = new URL(page);
    u.searchParams.set(PAY_FAILED_PARAM, "failed");
    return Response.redirect(u.toString(), 303);
  }
  back.searchParams.set("failed", "1");
  return Response.redirect(back.toString(), 303);
}
