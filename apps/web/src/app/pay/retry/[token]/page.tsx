import { formatMoney, getRetryTarget } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CheckCircle2, CircleAlert } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { payPayPalDueAction } from "./actions";
import { PayPalDueForm } from "./paypal-due-form";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Pay now" }, robots: { index: false } };

/**
 * The "Pay now" link in a failed-payment email (docs/PAYMENTS.md "When a recurring payment fails"). The link is signed
 * (see retryToken), so no login. Sends the buyer to the payment provider's own page for the failed charge;
 * PayPal has none, so the buyer confirms here and PayPal collects it from their account.
 */
export default async function PaymentRetryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const target = await withService(getDatabase(), (tx) => getRetryTarget(tx, decodeURIComponent(token)));
  if (target.kind === "not_found") notFound();
  if (target.kind === "redirect") redirect(target.url);
  if (target.kind === "paypal") {
    return (
      <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
        <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
          <CircleAlert className="mx-auto size-12 text-amber-500" />
          <h1 className="mt-4 text-2xl font-bold">Payment needed</h1>
          <p className="mt-2 text-black/60">
            {target.productName} · {formatMoney(target.amount, target.currency)}
          </p>
          <PayPalDueForm action={payPayPalDueAction.bind(null, decodeURIComponent(token))} />
          <p className="mt-6 text-sm text-black/50">{target.business}</p>
        </div>
      </main>
    );
  }
  const upToDate = target.kind === "up_to_date";
  return (
    <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
        {upToDate ? <CheckCircle2 className="mx-auto size-12 text-emerald-500" /> : <CircleAlert className="mx-auto size-12 text-amber-500" />}
        <h1 className="mt-4 text-2xl font-bold">{upToDate ? "Your payments are up to date" : "Payment needed"}</h1>
        <p className="mt-2 text-black/60">
          {upToDate
            ? "There's nothing to pay right now. Your access is active."
            : `Your payment for ${target.productName} is still due. Please contact ${target.business} to pay it and get your access back.`}
        </p>
        <p className="mt-6 text-sm text-black/50">{target.business}</p>
      </div>
    </main>
  );
}
