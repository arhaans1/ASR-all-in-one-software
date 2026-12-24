import { formatMoney, getOfferPage } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CheckCircle2 } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { OfferButtons } from "./offer-buttons";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "One more thing" }, robots: { index: false } };

/**
 * The upsell / downsell after a paid order (docs/PAYMENTS.md "Upsells and downsells"). The link is
 * signed for that order, so it only works for its buyer.
 */
export default async function OfferPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ error?: string | string[] }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const o = await withService(getDatabase(), (tx) => getOfferPage(tx, token));
  if (!o) notFound();
  // Already added (a refresh after paying) or too late: on to the thank-you page.
  if (o.accepted || o.expired) redirect(o.declineUrl);
  const error = typeof sp.error === "string" ? sp.error.slice(0, 200) : null;
  const color = o.primaryColor ?? "#16a34a";
  const price = formatMoney(o.amount, o.currency);
  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-10 text-[#0b0b10]">
      <div className="mx-auto w-full max-w-xl">
        <div className="mb-4 flex items-center justify-center gap-2 text-sm text-emerald-700">
          <CheckCircle2 className="size-4" /> Your payment for {o.boughtProductName} went through
        </div>
        <div className="rounded-3xl bg-white p-7 shadow-sm ring-1 ring-black/5 sm:p-9">
          <p className="text-center text-xs font-semibold tracking-wide text-black/50 uppercase">{o.step === "upsell" ? "Special offer" : "One last offer"}</p>
          <h1 className="mt-2 text-center text-2xl leading-tight font-bold sm:text-3xl">{o.headline}</h1>
          {o.description ? <p className="mt-4 text-[15px] leading-relaxed whitespace-pre-line text-black/70">{o.description}</p> : null}
          <div className="mt-6 rounded-2xl bg-black/[0.03] p-4 text-center">
            <p className="text-sm text-black/60">{o.productName}</p>
            <p className="text-3xl font-bold">{price}</p>
          </div>
          {error ? <p className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
          <OfferButtons acceptUrl={o.acceptUrl} declineUrl={o.declineUrl} color={color} yesLabel={`Yes, add it for ${price}`} />
          <p className="mt-4 text-center text-xs text-black/40">
            {o.oneClick ? "Charged to the card you just used. No need to enter it again." : "Your details are filled in, so it only takes a tap."}
          </p>
        </div>
        <p className="mt-6 text-center text-xs text-black/40">{o.businessName}</p>
      </div>
    </main>
  );
}
