import { accountPhoneCountry, getPublicProduct, HANDOFF_PARAM, loadCheckoutHandoff, portalReturnPath, productFunnelLook } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { CheckoutCard } from "@/components/checkout-card";
import { TrackerScript } from "@/components/tracker-script";
import { checkoutLook } from "@/lib/checkout-look";

export const dynamic = "force-dynamic";
const load = cache((id: string) => withService(getDatabase(), (tx) => getPublicProduct(tx, id)));
// A funnel's product: its checkout takes the funnel page's look (docs/FUNNELS.md "Checkout on your domain").
const loadLook = cache((id: string) => withService(getDatabase(), (tx) => productFunnelLook(tx, id)).catch(() => null));

export async function generateMetadata({ params }: { params: Promise<{ productId: string }> }): Promise<Metadata> {
  const p = await load((await params).productId);
  return p ? { title: { absolute: `${p.name} · ${p.businessName}` }, robots: { index: false } } : {};
}

/** Public checkout: buyer details, then the payment page of the gateway the product uses (Razorpay, PayU, …). */
export default async function CheckoutPage({ params, searchParams }: { params: Promise<{ productId: string }>; searchParams: Promise<{ coupon?: string | string[]; back?: string | string[]; [HANDOFF_PARAM]?: string | string[] }> }) {
  const p = await load((await params).productId);
  const sp = await searchParams;
  // ?back=/learn/<account>/...: after paying, back to that member-portal page.
  const back = p ? portalReturnPath(sp.back, p.subAccountId) : null;
  // A link like /pay/<id>?coupon=DIWALI20 fills in the code (it's still checked on the server).
  const couponParam = typeof sp.coupon === "string" && /^[A-Za-z0-9_-]{3,30}$/.test(sp.coupon) ? sp.coupon.toUpperCase() : "";
  if (!p) notFound();
  // Straight from a funnel's form: the buyer's details are filled in (docs/PAYMENTS.md "From a form to the checkout").
  const token = typeof sp[HANDOFF_PARAM] === "string" ? sp[HANDOFF_PARAM] : null;
  const [theme, phoneCountry, handoff] = await Promise.all([
    loadLook(p.id),
    accountPhoneCountry((fn) => withService(getDatabase(), fn), p.subAccountId),
    token ? withService(getDatabase(), (tx) => loadCheckoutHandoff(tx, token, p.id)).catch(() => null) : null,
  ]);
  const look = checkoutLook(theme);
  return (
    <>
      <TrackerScript />
      <CheckoutCard
        p={p}
        couponParam={couponParam}
        back={back ?? undefined}
        look={look}
        phoneCountry={phoneCountry}
        handoff={handoff && token ? { token, name: handoff.name, email: handoff.email, phone: handoff.phone } : undefined}
      />
    </>
  );
}
