import { getPublicProduct, portalReturnPath } from "@asr/core";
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
export default async function CheckoutPage({ params, searchParams }: { params: Promise<{ productId: string }>; searchParams: Promise<{ coupon?: string | string[]; back?: string | string[] }> }) {
  const p = await load((await params).productId);
  const sp = await searchParams;
  // ?back=/learn/<account>/...: after paying, back to that member-portal page.
  const back = p ? portalReturnPath(sp.back, p.subAccountId) : null;
  // A link like /pay/<id>?coupon=DIWALI20 fills in the code (it's still checked on the server).
  const couponParam = typeof sp.coupon === "string" && /^[A-Za-z0-9_-]{3,30}$/.test(sp.coupon) ? sp.coupon.toUpperCase() : "";
  if (!p) notFound();
  return (
    <>
      <TrackerScript />
      <CheckoutCard p={p} couponParam={couponParam} back={back ?? undefined} />
    </>
  );
}
