import { appOrigin, creditNoteLink, formatMoney, invoiceLink, levelFor, priceLabel, studentOrders, studentProfile, studentSubscriptions } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requirePortal } from "../_ui/load";
import { Avatar } from "../_ui/level";
import { PortalShell } from "../_ui/shell";
import { CancelSubscriptionButton } from "./cancel-button";
import { ChangePlan } from "./change-plan";
import { saveProfileAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "My account", robots: { index: false } };

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (iso: string | null) => (iso ? DATE.format(new Date(iso)) : null);

/** The buyer's own account page: profile, subscriptions and instalment plans (cancel, change plan), and past purchases with invoices. */
export default async function LearnAccount({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const { contactId, home, color } = await requirePortal(subAccountId);
  const { subs, profile, orders } = await withService(getDatabase(), async (tx) => ({
    subs: await studentSubscriptions(tx, subAccountId, contactId),
    profile: await studentProfile(tx, subAccountId, contactId),
    orders: await studentOrders(tx, subAccountId, contactId),
  }));
  const origin = appOrigin() ?? "";
  const lv = levelFor(profile?.points ?? 0);

  return (
    <PortalShell sub={subAccountId} tab="profile" home={home}>
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-5">
        <div className="flex items-center gap-4">
          <Avatar name={profile?.name ?? home.student.first_name ?? "?"} level={lv.level} color={color} size="lg" />
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold">{profile?.name ?? home.student.first_name ?? "My account"}</h1>
            <p className="truncate text-sm text-black/60">{home.student.email}</p>
            <Link href={`/learn/${subAccountId}/leaderboard`} className="text-sm font-medium hover:underline" style={{ color }}>
              Level {lv.level} · {profile?.points ?? 0} points
            </Link>
          </div>
        </div>

        {profile ? (
          <ActionForm action={saveProfileAction.bind(null, subAccountId)} className="mt-6 space-y-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
            <h2 className="font-semibold">Profile</h2>
            <label className="block text-sm font-medium">
              About you
              <textarea name="bio" rows={3} maxLength={500} defaultValue={profile.bio ?? ""} placeholder="A line or two other members will see" className="mt-1.5 w-full rounded-xl border border-black/10 px-3 py-2 text-[15px] font-normal outline-none" />
            </label>
            <label className="block text-sm font-medium">
              Website or social link
              <input name="link" type="text" inputMode="url" maxLength={300} defaultValue={profile.link ?? ""} placeholder="instagram.com/yourname" className="mt-1.5 w-full rounded-xl border border-black/10 px-3 py-2 text-[15px] font-normal outline-none" />
            </label>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Email me when</legend>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="notifyReplies" defaultChecked={profile.notify_replies} className="size-4" /> someone replies to my posts
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="notifyAnnouncements" defaultChecked={profile.notify_announcements} className="size-4" /> {home.business_name} posts an announcement
              </label>
            </fieldset>
            <p className="text-xs text-black/50">Other members see your first name, last initial, level, and what you write here. Never your email.</p>
            <SubmitButton size="sm">Save</SubmitButton>
          </ActionForm>
        ) : null}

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
        <h2 className="mt-8 font-semibold">Purchases</h2>
        {orders.length === 0 ? (
          <p className="mt-3 text-sm text-black/60">You haven&apos;t bought anything yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-black/5 rounded-2xl bg-white shadow-sm ring-1 ring-black/5" data-testid="portal-purchases">
            {orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {o.product_name}
                    {o.subscription_seq ? <span className="font-normal text-black/60"> · payment {o.subscription_seq}</span> : null}
                  </p>
                  <p className="text-sm text-black/60">
                    {[day(o.paid_at), o.amount === 0 ? "Free" : formatMoney(o.amount, o.currency)].filter(Boolean).join(" · ")}
                    {o.status === "refunded" ? " · Refunded" : o.refunded_amount > 0 ? ` · ${formatMoney(o.refunded_amount, o.currency)} refunded` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 text-sm font-medium">
                  {o.invoice ? (
                    <a href={invoiceLink(origin, o.invoice.id)} target="_blank" rel="noopener" className="hover:underline" style={{ color }}>
                      Invoice {o.invoice.number}
                    </a>
                  ) : null}
                  {o.credit_notes.map((c) => (
                    <a key={c.id} href={creditNoteLink(origin, c.id)} target="_blank" rel="noopener" className="hover:underline" style={{ color }}>
                      Credit note {c.number}
                    </a>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-6 text-xs text-black/50">To change how you pay or for anything else about a payment, contact {home.business_name}.</p>
      </div>
    </PortalShell>
  );
}
