import { openOrder } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";
import { tooManyFor } from "@/lib/started-payment";

export const dynamic = "force-dynamic";

/** Another try at an order's pop-up: what opens it now (PayU needs a new transaction id after a failed or cancelled one). */
export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  if (tooManyFor(`again:${orderId}`, request.headers, 20)) return Response.json({ error: "Too many attempts." }, { status: 429 });
  const origin = await requestOrigin();
  const o = await withService(getDatabase(), (tx) => openOrder(tx, orderId, origin)).catch(() => null);
  return Response.json({ popup: o?.popup ?? null }, { headers: { "cache-control": "no-store" } });
}
