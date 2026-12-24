import { reviewSiteLink } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";

export const dynamic = "force-dynamic";

/** "Post a review": records the click and sends the contact to the account's review page (https links only). */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const url = await withAnon(getDatabase(), (tx) => reviewSiteLink(tx, token));
  // Relative: stays on the address the link was opened on (a client's own domain, say).
  return new Response(null, { status: 303, headers: { location: url ?? `/rate/${encodeURIComponent(token)}` } });
}
