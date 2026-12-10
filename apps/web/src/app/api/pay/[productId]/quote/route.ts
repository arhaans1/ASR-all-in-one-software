import { quoteCheckout } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

// Coupon guessing: at most 20 quotes per product per IP in 10 minutes (per server instance).
const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 20;
}

/** The checkout price with the quantity, the order bump and a coupon (docs/PAYMENTS.md). */
export async function POST(request: Request, { params }: { params: Promise<{ productId: string }> }) {
  const { productId } = await params;
  const text = await request.text();
  if (text.length > 1000) return Response.json({ error: "Too much data." }, { status: 413 });
  let body: { bump?: unknown; coupon?: unknown; quantity?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${productId}:${ip}`)) return Response.json({ error: "Too many tries. Please wait a few minutes." }, { status: 429 });
  try {
    const quote = await withService(getDatabase(), (tx) =>
      quoteCheckout(tx, productId, { bump: body.bump === true, quantity: typeof body.quantity === "number" ? body.quantity : 1, coupon: typeof body.coupon === "string" ? body.coupon.slice(0, 30) : "" }),
    );
    if (!quote) return Response.json({ error: "This product can't be bought right now." }, { status: 404 });
    return Response.json(quote);
  } catch (error) {
    console.error("checkout quote failed", error);
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}
