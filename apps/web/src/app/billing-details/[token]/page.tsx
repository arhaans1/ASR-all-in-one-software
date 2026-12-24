import { getBillingDetailsForm } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { BillingForm } from "./billing-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Your billing details" }, robots: { index: false, follow: false } };

/**
 * The contact's billing details form (docs/PAYMENTS.md "Client billing details"), from a signed link the team sent.
 * What they enter goes on their company and is used on proposals, estimates, contracts and invoices.
 */
export default async function BillingDetailsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const form = await withService(getDatabase(), (tx) => getBillingDetailsForm(tx, decodeURIComponent(token)));
  return (
    <main data-light-page="" className="flex min-h-dvh items-center justify-center bg-neutral-50 px-4 py-10 text-neutral-900">
      <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5">
        {form ? (
          <div className="space-y-5">
            <div>
              <h1 className="text-xl font-semibold">{form.name ? `Hi ${form.name.split(" ")[0]}, your` : "Your"} billing details for {form.business}</h1>
              <p className="mt-1 text-sm text-neutral-600">These go on your invoices. Fill in what you have; GSTIN and PAN are only needed if you have them.</p>
            </div>
            <BillingForm token={decodeURIComponent(token)} values={form} />
          </div>
        ) : (
          <div className="space-y-2">
            <h1 className="text-xl font-semibold">This link has expired</h1>
            <p className="text-sm text-neutral-600">Ask the business that sent it for a new one.</p>
          </div>
        )}
      </div>
    </main>
  );
}
