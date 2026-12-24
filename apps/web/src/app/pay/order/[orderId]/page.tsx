import { formatMoney, openOrder, portalBack } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { notFound, redirect } from "next/navigation";
import { requestOrigin } from "@/lib/actions";
import { startedPayment } from "@/lib/started-payment";
import { PayOrderButton } from "./pay-order-button";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Complete your payment" }, robots: { index: false } };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

/**
 * One order's payment (docs/PAYMENTS.md "Checkout pop-ups"): opens the gateway's window by itself, for checkouts that
 * started where it can't open: a frame on another page, or booking.js on a custom page. Shows what a gateway's own payment
 * page would: the business, what it's for and the amount.
 */
export default async function PayOrderPage({ params, searchParams }: { params: Promise<{ orderId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orderId } = await params;
  const back = portalBack(one((await searchParams).back));
  const origin = await requestOrigin();
  const o = await withService(getDatabase(), (tx) => openOrder(tx, orderId, origin, back));
  if (!o) notFound();
  if (o.status !== "pending") redirect(`/pay/return?order=${orderId}${back ? `&back=${encodeURIComponent(back)}` : ""}`);
  const color = o.brand.color ?? "#0b0b10";
  return (
    <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
        {o.brand.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- the business's logo, any https image
          <img src={o.brand.logoUrl} alt={o.brand.name} className="mx-auto h-12 w-auto max-w-48 object-contain" />
        ) : (
          <p className="text-sm text-black/50">{o.brand.name}</p>
        )}
        <h1 className="mt-4 text-xl font-bold">{o.title}</h1>
        <p className="mt-2 text-3xl font-bold">{formatMoney(o.amount, o.currency)}</p>
        {o.url ? (
          <PayOrderButton started={startedPayment({ orderId, url: o.url, popup: o.popup }, origin, back)} label={`Pay ${formatMoney(o.amount, o.currency)}`} color={color} />
        ) : (
          <p className="mt-6 text-sm text-black/60">This payment link has expired. Go back and start the checkout again.</p>
        )}
      </div>
    </main>
  );
}
