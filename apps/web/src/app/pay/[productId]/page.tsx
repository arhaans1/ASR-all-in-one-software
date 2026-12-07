import { checkoutPaymentOptions, getPublicProduct, portalReturnPath } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { CheckoutCard } from "@/components/checkout-card";
import { TrackerScript } from "@/components/tracker-script";

export const dynamic = "force-dynamic";
const load = cache((id: string) => withService(getDatabase(), (tx) => getPublicProduct(tx, id)));

export async function generateMetadata({ params }: { params: Promise<{ productId: string }> }): Promise<Metadata> {
  const p = await load((await params).productId);
  return p ? { title: { absolute: `${p.name} · ${p.businessName}` }, robots: { index: false } } : {};
}

/** Public checkout: buyer details, then the client's Razorpay / Stripe payment page. */
export default async function CheckoutPage({ params, searchParams }: { params: Promise<{ productId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const id = (await params).productId;
  const sp = await searchParams;
  // Payment options (docs/PAYMENTS.md): ?from=<the product whose link was shared> keeps its choices while the buyer
  // switches between them; without it, the page's own product.
  const main = typeof sp.from === "string" ? sp.from : id;
  const [p, options] = await Promise.all([load(id), withService(getDatabase(), (tx) => checkoutPaymentOptions(tx, main, id))]);
  // ?back=/learn/<account>/...: after paying, back to that member-portal page.
  const back = p ? portalReturnPath(sp.back, p.subAccountId) : null;
  // A link like /pay/<id>?coupon=DIWALI20 fills in the code (it's still checked on the server).
  const couponParam = typeof sp.coupon === "string" && /^[A-Za-z0-9_-]{3,30}$/.test(sp.coupon) ? sp.coupon.toUpperCase() : "";
  if (!p) notFound();
  const choices = options.map((o) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === "string" && k !== "from") q.set(k, v);
    if (main !== o.productId) q.set("from", main);
    const qs = q.toString();
    return { ...o, href: `/pay/${o.productId}${qs ? `?${qs}` : ""}` };
  });
  return (
    <>
      <TrackerScript />
      <CheckoutCard p={p} couponParam={couponParam} back={back ?? undefined} choices={choices} />
    </>
  );
}
