import { accountPhoneCountry, checkoutPaymentOptions, getPublicProduct, HANDOFF_PARAM, loadCheckoutHandoff, loadPlanCheckoutTarget, accountPortalReturnPath, PLAN_FOR_PARAM, portalReturnPath, productFunnelLook } from "@asr/core";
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
export default async function CheckoutPage({ params, searchParams }: { params: Promise<{ productId: string }>; searchParams: Promise<{ coupon?: string | string[]; back?: string | string[]; from?: string | string[]; [HANDOFF_PARAM]?: string | string[] } & Record<string, string | string[] | undefined>> }) {
  const id = (await params).productId;
  const sp = await searchParams;
  // Payment options (docs/PAYMENTS.md): ?from=<the product whose link was shared> keeps its choices while the buyer
  // switches between them; without it, the page's own product.
  const main = typeof sp.from === "string" ? sp.from : id;
  const [p, options] = await Promise.all([load(id), withService(getDatabase(), (tx) => checkoutPaymentOptions(tx, main, id)).catch(() => [])]);
  // ?back=/learn/<portal>/...: after paying, back to that member-portal page (one of the account's portals).
  const back = p ? await withService(getDatabase(), (tx) => accountPortalReturnPath(tx, sp.back, p.subAccountId)).catch(() => portalReturnPath(sp.back, p.subAccountId)) : null;
  // A link like /pay/<id>?coupon=DIWALI20 fills in the code (it's still checked on the server).
  const couponParam = typeof sp.coupon === "string" && /^[A-Za-z0-9_-]{3,30}$/.test(sp.coupon) ? sp.coupon.toUpperCase() : "";
  if (!p) notFound();
  // Straight from a funnel's form: the buyer's details are filled in (docs/PAYMENTS.md "From a form to the checkout").
  const token = typeof sp[HANDOFF_PARAM] === "string" ? sp[HANDOFF_PARAM] : null;
  // A client plan paid for an existing client account (docs/HIERARCHY.md "Paying for an existing account"): the signed
  // ?for= link names the account; checked again when the payment starts.
  const forToken = typeof sp[PLAN_FOR_PARAM] === "string" ? sp[PLAN_FOR_PARAM] : null;
  const [theme, phoneCountry, handoff, target] = await Promise.all([
    loadLook(p.id),
    accountPhoneCountry((fn) => withService(getDatabase(), fn), p.subAccountId),
    token ? withService(getDatabase(), (tx) => loadCheckoutHandoff(tx, token, p.id)).catch(() => null) : null,
    forToken ? withService(getDatabase(), (tx) => loadPlanCheckoutTarget(tx, p.id, forToken)).catch(() => ({ invalid: "This payment link couldn't be checked. Please try again." })) : null,
  ]);
  const look = checkoutLook(theme);
  // A link tied to one account is for this product only: no switching to the other payment options.
  const choices = forToken ? [] : options.map((o) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === "string" && k !== "from") q.set(k, v);
    if (main !== o.productId) q.set("from", main);
    const qs = q.toString();
    return { ...o, href: `/pay/${o.productId}${qs ? `?${qs}` : ""}` };
  });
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
        choices={choices}
        planFor={
          !target
            ? undefined
            : "invalid" in target
              ? { problem: target.invalid }
              : { token: forToken!, accountName: target.accountName, ownerName: target.ownerName ?? "", ownerEmail: target.ownerEmail ?? "", currentPlanName: target.currentPlanName, problem: target.problem }
        }
      />
    </>
  );
}
