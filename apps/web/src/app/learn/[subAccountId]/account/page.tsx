import { priceLabel, studentHome, studentSubscriptions } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentStudent } from "@/lib/learn";
import { signOutAction } from "../actions";
import { CancelSubscriptionButton } from "./cancel-button";
import { ChangePlan } from "./change-plan";

export const dynamic = "force-dynamic";
export const metadata = { title: "My account", robots: { index: false } };

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (iso: string | null) => (iso ? DATE.format(new Date(iso)) : null);

/** The buyer's own account page: their subscriptions and instalment plans, and cancelling a subscription. */
export default async function LearnAccount({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(`/learn/${subAccountId}`);
  const { home, subs } = await withService(getDatabase(), async (tx) => ({
    home: await studentHome(tx, subAccountId, contactId),
    subs: await studentSubscriptions(tx, subAccountId, contactId),
  }));
  if (!home?.student) redirect(`/learn/${subAccountId}`);
  const color = home.branding?.primaryColor ?? "#4f46e5";

  return (
    <main className="min-h-screen bg-[#f6f6f8] text-[#0b0b10]">
      <header className="border-b border-black/5 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
          <Link href={`/learn/${subAccountId}`} className="font-semibold">{home.business_name}</Link>
          <form action={signOutAction.bind(null, subAccountId)}><button className="text-sm text-black/60 hover:text-black">Sign out</button></form>
        </div>
      </header>
      <div className="mx-auto max-w-3xl px-5 py-10">
        <Link href={`/learn/${subAccountId}`} className="text-sm text-black/60 hover:underline">← My courses</Link>
        <h1 className="mt-3 text-2xl font-bold">My account</h1>
        <p className="mt-1 text-sm text-black/60">{home.student.email}</p>

        <h2 className="mt-8 font-semibold">Subscriptions and payment plans</h2>
        {subs.length === 0 ? (
          <p className="mt-3 text-sm text-black/60">You don&apos;t have any subscriptions.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {subs.map((s) => {
              const live = s.status === "active" || s.status === "past_due";
              const label = priceLabel(s.amount, s.currency, { billing: s.billing, interval: s.interval, intervalCount: s.interval_count, instalmentCount: s.total_count });
              const end = day(s.current_period_end);
              return (
                <li key={s.id} className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">{s.product_name}</p>
                      <p className="text-sm text-black/60">
                        {label}
                        {s.billing === "instalments" && s.total_count ? ` · ${s.paid_count} of ${s.total_count} paid` : ""}
                      </p>
                      {s.switching_to ? <p className="mt-1 text-sm text-black/60">Switching to {s.switching_to} at your next renewal{end ? ` (${end})` : ""}.</p> : null}
                      <p className="mt-1 text-sm">
                        {!live
                          ? s.status === "completed"
                            ? "All payments made."
                            : `Ended${day(s.ended_at) ? ` on ${day(s.ended_at)}` : ""}.`
                          : s.ending
                            ? s.trial_ends_at
                              ? `Cancelled. Your free trial runs until ${day(s.trial_ends_at)}; you won't be charged.`
                              : `Cancelled. Your access stays until ${end ?? "the end of the paid period"}; you won't be charged again.`
                            : s.trial_ends_at
                              ? `Free trial until ${day(s.trial_ends_at)}. Your first payment is on that day.`
                            : s.status === "past_due"
                              ? "Your last payment didn't go through. The payment provider will try again."
                              : end
                                ? `${s.billing === "instalments" ? "Next payment" : "Renews"} on ${end}.`
                                : "Active."}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-start gap-2">
                      {s.plans.length > 0 ? (
                        <ChangePlan
                          subAccountId={subAccountId}
                          subscriptionId={s.id}
                          renews={end}
                          color={color}
                          plans={s.plans.map((p) => ({
                            productId: p.product_id,
                            now: p.mode === "now",
                            label: `${p.name}: ${priceLabel(p.amount, p.currency, { billing: "subscription", interval: p.interval, intervalCount: p.interval_count, instalmentCount: null })}`,
                          }))}
                        />
                      ) : null}
                      {live && !s.ending && s.billing === "subscription" ? (
                        <CancelSubscriptionButton subAccountId={subAccountId} subscriptionId={s.id} until={end} color={color} />
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-6 text-xs text-black/50">To change how you pay or for anything else about a payment, contact {home.business_name}.</p>
      </div>
    </main>
  );
}
