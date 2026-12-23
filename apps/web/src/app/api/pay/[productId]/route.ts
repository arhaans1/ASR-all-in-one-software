import { handoffTracking, loadCheckoutHandoff, portalBack, startCheckout, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ZodError } from "zod";
import { requestOrigin } from "@/lib/actions";
import { startedPayment } from "@/lib/started-payment";
import { requestTracking } from "@/lib/tracker";

export const dynamic = "force-dynamic";

const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 10;
}

/**
 * Starts a checkout with the client's provider. Our own form sends `popup: true` and gets what opens the gateway's window
 * (docs/PAYMENTS.md "Checkout pop-ups"); anything else gets the gateway's payment page (`url`), as always.
 */
export async function POST(request: Request, { params }: { params: Promise<{ productId: string }> }) {
  const { productId } = await params;
  const text = await request.text();
  if (text.length > 20_000) return Response.json({ error: "Too much data." }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${productId}:${ip}`)) return Response.json({ error: "Too many attempts. Please try again later." }, { status: 429 });
  try {
    const origin = await requestOrigin();
    const back = typeof body.back === "string" ? body.back.slice(0, 200) : undefined;
    const result = await withService(getDatabase(), async (tx) => {
      // Straight from a funnel's form (?asr_h on the checkout link): its contact and tracking (docs/PAYMENTS.md).
      const handoff = await loadCheckoutHandoff(tx, body.handoff, productId).catch(() => null);
      return startCheckout(
        tx,
        productId,
        {
          name: String(body.name ?? ""),
          email: String(body.email ?? ""),
          phone: String(body.phone ?? ""),
          bump: body.bump === true,
          quantity: typeof body.quantity === "number" ? body.quantity : 1,
          coupon: typeof body.coupon === "string" ? body.coupon.slice(0, 30) : "",
          back,
          tracking: handoffTracking(handoff, requestTracking(request, body.tracking)),
          handoff,
          // Paying a client plan for an existing account (the signed ?for= link; checked on the server).
          planFor: typeof body.for === "string" ? body.for.slice(0, 120) : undefined,
          popup: body.popup === true,
        },
        origin,
      );
    });
    if ("popup" in result && result.popup) return Response.json(startedPayment(result, origin, portalBack(back)));
    return Response.json({ url: result.url, ...("razorpay" in result && result.razorpay ? { razorpay: result.razorpay } : {}) });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your details." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400 });
    console.error("checkout failed", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
