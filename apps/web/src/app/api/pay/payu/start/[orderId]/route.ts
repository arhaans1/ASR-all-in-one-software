import { payuStartForm } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * PayU takes a browser form post, not an API call: the checkout sends the buyer here, and this page posts the order's
 * signed form (amount, buyer, return URLs, hash made with the client's salt on the server) straight on to PayU.
 */
export async function GET(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const origin = await requestOrigin();
  const back = new URL(request.url).searchParams.get("back");
  const form = await withService(getDatabase(), (tx) => payuStartForm(tx, orderId, origin, back)).catch((error) => {
    console.error("payu start failed", (error as { name?: string })?.name ?? "error");
    return null;
  });
  if (!form) {
    return new Response("<!doctype html><title>Payment</title><p>This payment link has expired. Go back and start the checkout again.</p>", {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const inputs = Object.entries(form.fields)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Redirecting to PayU…</title></head><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px"><form id="payu" method="post" action="${esc(form.action)}">${inputs}<p>Taking you to PayU to pay…</p><noscript><button type="submit">Continue to PayU</button></noscript></form><script>document.getElementById("payu").submit()</script></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
