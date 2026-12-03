import { acceptOffer, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";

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
 * "Yes" on an upsell / downsell page (a plain form post): charges the card kept at checkout (Stripe)
 * or opens a filled-in checkout, then sends the buyer on (303). Problems go back to the offer page.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const back = (error: string) => new Response(null, { status: 303, headers: { Location: `/pay/offer/${encodeURIComponent(token)}?error=${encodeURIComponent(error)}` } });
  if (tooMany(token.slice(0, 40))) return back("Too many attempts. Please wait a few minutes.");
  try {
    const origin = await requestOrigin();
    const { url } = await withService(getDatabase(), (tx) => acceptOffer(tx, token, origin));
    return new Response(null, { status: 303, headers: { Location: url } });
  } catch (error) {
    if (error instanceof UserFacingError) return back(error.message);
    console.error("offer accept failed", error);
    return back("Something went wrong. Please try again.");
  }
}
