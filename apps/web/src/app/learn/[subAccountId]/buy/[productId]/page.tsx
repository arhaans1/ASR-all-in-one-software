import { getPublicProduct, portalReturnPath } from "@asr/core";
import { notFound } from "next/navigation";
import { CheckoutCard } from "@/components/checkout-card";
import { requirePortal } from "../../_ui/load";
import { portalTx } from "@/lib/learn";
import { portalIdOf } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Checkout", robots: { index: false } };

/**
 * Paying from inside the portal: the same checkout as /pay, with the member's name and email
 * filled in (access goes to this account) and, once paid, straight back to the page they came from.
 */
export default async function PortalBuy({ params, searchParams }: { params: Promise<{ subAccountId: string; productId: string }>; searchParams: Promise<{ from?: string | string[] }> }) {
  const { subAccountId: sub, productId } = await params;
  const { home } = await requirePortal(sub, `/buy/${productId}`);
  if (!/^[0-9a-f-]{36}$/i.test(productId)) notFound();
  const p = await portalTx((tx) => getPublicProduct(tx, productId));
  if (!p || p.subAccountId !== sub) notFound();
  // Back to this portal (docs/MULTI-PORTAL.md): its own /learn/<portal> paths only.
  const portalId = await portalIdOf(sub);
  const back = portalReturnPath((await searchParams).from, sub, [portalId]) ?? `/learn/${portalId}/learning`;
  const email = home.student.email;
  return <CheckoutCard p={p} back={back} prefill={email ? { name: home.student.first_name ?? "", email } : undefined} />;
}
