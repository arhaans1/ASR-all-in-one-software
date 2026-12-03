import { getPublicProduct, portalReturnPath } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { notFound } from "next/navigation";
import { CheckoutCard } from "@/components/checkout-card";
import { requirePortal } from "../../_ui/load";

export const dynamic = "force-dynamic";
export const metadata = { title: "Checkout", robots: { index: false } };

/**
 * Paying from inside the portal: the same checkout as /pay, with the member's name and email
 * filled in (access goes to this account) and, once paid, straight back to the page they came from.
 */
export default async function PortalBuy({ params, searchParams }: { params: Promise<{ subAccountId: string; productId: string }>; searchParams: Promise<{ from?: string | string[] }> }) {
  const { subAccountId: sub, productId } = await params;
  const { home } = await requirePortal(sub);
  if (!/^[0-9a-f-]{36}$/i.test(productId)) notFound();
  const p = await withService(getDatabase(), (tx) => getPublicProduct(tx, productId));
  if (!p || p.subAccountId !== sub) notFound();
  const back = portalReturnPath((await searchParams).from, sub) ?? `/learn/${sub}/learning`;
  const email = home.student.email;
  return <CheckoutCard p={p} back={back} prefill={email ? { name: home.student.first_name ?? "", email } : undefined} />;
}
