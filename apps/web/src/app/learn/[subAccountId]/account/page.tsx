import { creditNoteLink, formatMoney, invoiceLink, levelFor, portalWords, priceLabel, PROFILE_LINKS_MAX, retryToken, studentDocuments, studentOrders, studentProfile, studentSubscriptions, type StudentDocument } from "@asr/core";
import { KIND_LABEL } from "@asr/core/document-math";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requirePortal } from "../_ui/load";
import { Avatar } from "../_ui/level";
import { card, PortalCanvas } from "../_ui/ui";
import { PortalShell } from "../_ui/shell";
import { CancelSubscriptionButton } from "./cancel-button";
import { ChangePlan } from "./change-plan";
import { saveAvatarAction, saveProfileAction } from "../actions";
import { LinksField } from "./links-field";
import { PhotoForm } from "./photo-form";
import { requestOrigin } from "@/lib/actions";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { InstallAppCard } from "../_ui/install-app";

export const dynamic = "force-dynamic";
export const metadata = { title: "My account", robots: { index: false } };

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (iso: string | null) => (iso ? DATE.format(new Date(iso)) : null);
const date = (d: string | null) => (d ? DATE.format(new Date(`${d}T12:00:00+05:30`)) : null);
const todayInIndia = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/** Where a document stands, in the client's words, and whether it's waiting on them. */
function docState(d: StudentDocument): { text: string; todo: boolean; late?: boolean } {
  if (d.status === "paid") return { text: "Paid", todo: false };
  if (d.status === "accepted") return { text: "Accepted", todo: false };
  if (d.status === "signed") return { text: "Signed", todo: false };
  if (d.status === "declined") return { text: "Declined", todo: false };
  if (d.kind === "invoice") {
    const late = Boolean(d.dueDate && d.dueDate < todayInIndia());
    return { text: late ? `Overdue since ${date(d.dueDate)}` : d.dueDate ? `Due ${date(d.dueDate)}` : "To pay", todo: true, late };
  }
  return { text: d.kind === "contract" ? "Waiting for your signature" : "Waiting for your answer", todo: true };
}

/** The buyer's own account page: their subscriptions and instalment plans (and cancelling one), past purchases with GST invoices, and the invoices and documents sent to them. */
export default async function LearnAccount({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const base = await portalBase(subAccountId);
  const { contactId, home, color } = await requirePortal(subAccountId);
  const { subs, profile, orders, docs } = await portalTx(async (tx) => ({
    subs: await studentSubscriptions(tx, subAccountId, contactId),
    profile: await studentProfile(tx, subAccountId, contactId),
    orders: await studentOrders(tx, subAccountId, contactId),
    docs: await studentDocuments(tx, subAccountId, contactId),
  }));
  // On the address the member is on (the portal's own domain, say): every address serves their invoices.
  const origin = await requestOrigin();
  const lv = levelFor(profile?.points ?? 0);

  return (
    <PortalShell sub={subAccountId} tab="profile" home={home}>
      <PortalCanvas width="max-w-3xl">
        <div className={`flex items-center gap-4 p-5 ${card}`}>
          <Avatar name={profile?.full_name ?? profile?.name ?? home.student.first_name ?? "?"} level={lv.level} color={color} size="lg" src={profile?.avatar_url} />
          <div className="min-w-0">
            <h1 className="truncate text-2xl leading-tight font-bold tracking-tight">{profile?.full_name ?? profile?.name ?? home.student.first_name ?? "My account"}</h1>
            <p className="text-sm break-all text-[var(--muted)]">{home.student.email}</p>
            <Link href={`${base}/leaderboard`} className="mt-1 inline-flex h-7 items-center rounded-full px-2.5 text-[13px] font-semibold" style={{ color: "var(--primary-ink)", background: "var(--primary-soft)" }}>
              Level {lv.level} · {profile?.points ?? 0} points
            </Link>
          </div>
        </div>

        {profile ? (
          <section aria-label="Photo" className={`mt-4 flex items-center gap-4 p-5 ${card}`}>
            <Avatar name={profile.full_name ?? profile.name} color={color} src={profile.avatar_url} />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-bold tracking-tight">Photo</h2>
              <p className="text-[13px] text-[var(--muted)]">Shown on the Members tab and your profile. JPG, PNG or WebP, up to 5 MB.</p>
            </div>
            <PhotoForm action={saveAvatarAction.bind(null, subAccountId)} hasPhoto={Boolean(profile.avatar_url)} color={color} />
          </section>
        ) : null}
        {profile ? (
          <ActionForm action={saveProfileAction.bind(null, subAccountId)} className="mt-4 space-y-4 rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
            <h2 className="text-lg font-bold tracking-tight">Profile</h2>
            <label className="block text-sm font-medium">
              Headline
              <input name="headline" type="text" maxLength={80} defaultValue={profile.headline ?? ""} placeholder="What you do, in one line" className="mt-1.5 w-full rounded-xl border border-black/10 bg-white px-3.5 py-2.5 text-base font-normal outline-none focus:border-black/30" />
            </label>
            <label className="block text-sm font-medium">
              About you
              <textarea name="bio" rows={3} maxLength={500} defaultValue={profile.bio ?? ""} placeholder={`A line or two other ${portalWords(home.branding).members} will see`} className="mt-1.5 w-full rounded-xl border border-black/10 bg-white px-3.5 py-2.5 text-base font-normal outline-none focus:border-black/30" />
            </label>
            <label className="block text-sm font-medium">
              Location
              <input name="location" type="text" maxLength={80} autoComplete="address-level2" defaultValue={profile.location ?? ""} placeholder="City, country" className="mt-1.5 w-full rounded-xl border border-black/10 bg-white px-3.5 py-2.5 text-base font-normal outline-none focus:border-black/30" />
            </label>
            <LinksField initial={profile.links ?? (profile.link ? [profile.link] : [])} max={PROFILE_LINKS_MAX} color={color} />
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Email me when</legend>
              <label className="flex min-h-11 items-center gap-3 text-[15px]">
                <input type="checkbox" name="notifyReplies" defaultChecked={profile.notify_replies} className="size-5 shrink-0 rounded" style={{ accentColor: color }} /> someone replies to my posts
              </label>
              <label className="flex min-h-11 items-center gap-3 text-[15px]">
                <input type="checkbox" name="notifyAnnouncements" defaultChecked={profile.notify_announcements} className="size-5 shrink-0 rounded" style={{ accentColor: color }} /> {home.business_name} posts an announcement
              </label>
              <label className="flex min-h-11 items-center gap-3 text-[15px]">
                <input type="checkbox" name="notifyUnlocks" defaultChecked={profile.notify_unlocks ?? true} className="size-5 shrink-0 rounded" style={{ accentColor: color }} /> a new module of my course opens
              </label>
            </fieldset>
            <p className="text-[13px] text-[var(--muted)]">Other {portalWords(home.branding).members} see your name and photo on the Members tab, your level, and your headline, bio, location and links. Never your email.</p>
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        ) : null}

        <InstallAppCard base={base} name={home.business_name} color={color} />

        <h2 className="mt-8 px-1 text-lg font-bold tracking-tight">Subscriptions and payment plans</h2>
        {subs.length === 0 ? (
          <p className={`mt-3 px-5 py-4 text-sm text-[var(--muted)] ${card}`}>You don&apos;t have any subscriptions.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {subs.map((s) => {
              const live = s.status === "active" || s.status === "past_due";
              const label = priceLabel(s.amount, s.currency, { billing: s.billing, interval: s.interval, intervalCount: s.interval_count, instalmentCount: s.total_count });
              const end = day(s.current_period_end);
              return (
                <li key={s.id} className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">{s.product_name}</p>
                      <p className="text-sm text-[var(--muted)]">
                        {label}
                        {s.billing === "instalments" && s.total_count ? ` · ${s.paid_count} of ${s.total_count} paid` : ""}
                      </p>
                      {s.switching_to ? <p className="mt-1 text-sm text-[var(--muted)]">Switching to {s.switching_to} at your next renewal{end ? ` (${end})` : ""}.</p> : null}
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
                            : s.paused_at
                              ? `Paused since ${day(s.paused_at)}: no payments until it's resumed.`
                            : s.status === "past_due"
                              ? "Payment failed: your access is paused until it's paid. The payment provider will also try again."
                              : end
                                ? `${s.billing === "instalments" ? "Next payment" : "Renews"} on ${end}.`
                                : "Active."}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-start gap-2">
                      {s.status === "past_due" && !s.paused_at ? (
                        <a
                          href={`/pay/retry/${retryToken(s.id)}`}
                          className="inline-flex h-11 items-center rounded-xl px-4 text-sm font-semibold text-white"
                          style={{ backgroundColor: color }}
                        >
                          Payment failed — Pay now
                        </a>
                      ) : null}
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
        <h2 className="mt-8 px-1 text-lg font-bold tracking-tight">Purchases</h2>
        {orders.length === 0 ? (
          <p className={`mt-3 px-5 py-4 text-sm text-[var(--muted)] ${card}`}>You haven&apos;t bought anything yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-black/5 rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" data-testid="portal-purchases">
            {orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {o.product_name}
                    {o.subscription_seq ? <span className="font-normal text-[var(--muted)]"> · payment {o.subscription_seq}</span> : null}
                  </p>
                  <p className="text-sm text-[var(--muted)]">
                    {[day(o.paid_at), o.amount === 0 ? "Free" : formatMoney(o.amount, o.currency)].filter(Boolean).join(" · ")}
                    {o.status === "refunded" ? " · Refunded" : o.refunded_amount > 0 ? ` · ${formatMoney(o.refunded_amount, o.currency)} refunded` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 text-sm font-medium">
                  {o.invoice ? (
                    <a href={invoiceLink(origin, o.invoice.id)} target="_blank" rel="noopener" className="hover:underline" style={{ color: "var(--primary-ink)" }}>
                      Invoice {o.invoice.number}
                    </a>
                  ) : null}
                  {o.credit_notes.map((c) => (
                    <a key={c.id} href={creditNoteLink(origin, c.id)} target="_blank" rel="noopener" className="hover:underline" style={{ color: "var(--primary-ink)" }}>
                      Credit note {c.number}
                    </a>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        <h2 className="mt-8 px-1 text-lg font-bold tracking-tight">Invoices and documents</h2>
        {docs.length === 0 ? (
          <p className={`mt-3 px-5 py-4 text-sm text-[var(--muted)] ${card}`}>Nothing here yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-black/5 rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" data-portal-documents="">
            {docs.map((d) => {
              const st = docState(d);
              return (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" data-portal-document={d.number}>
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {KIND_LABEL[d.kind]} {d.number}
                      {d.title ? <span className="font-normal text-[var(--muted)]"> · {d.title}</span> : null}
                    </p>
                    <p className="text-sm text-[var(--muted)]">
                      {date(d.issueDate)}
                      {d.total ? ` · ${formatMoney(d.total, d.currency)}` : ""}
                      {d.kind === "invoice" && d.left > 0 && d.left < d.total ? ` · ${formatMoney(d.left, d.currency)} left to pay` : ""}
                    </p>
                    <p className={`text-sm ${st.late ? "font-medium text-[var(--danger)]" : st.todo ? "font-medium" : "text-[var(--muted)]"}`}>{st.text}</p>
                  </div>
                  <a href={d.path} target="_blank" rel="noopener" className="inline-flex h-11 items-center rounded-xl px-4 text-sm font-semibold text-white" style={{ backgroundColor: color }}>
                    {st.todo ? (d.kind === "invoice" ? "View and pay" : d.kind === "contract" ? "View and sign" : "View and answer") : "View"}
                    <span className="sr-only"> {KIND_LABEL[d.kind].toLowerCase()} {d.number}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}

        <p className="mt-6 px-1 text-[13px] text-[var(--muted)]">To change how you pay or for anything else about a payment, contact {home.business_name}.</p>
      </PortalCanvas>
    </PortalShell>
  );
}
