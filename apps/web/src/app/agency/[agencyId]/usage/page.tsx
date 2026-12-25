import {
  agencyStorage,
  billingConfig,
  bytesLabel,
  emailUsageByAccount,
  formatMoney,
  getAgencyBillingPause,
  getAgencyBillingProfile,
  getAgencySubscription,
  getAgencyUsage,
  parseUsageMonth,
  startOfUtcMonth,
  listAgencyInvoices,
  PAID_PLANS,
  PLAN_KEYS,
  PLANS,
  planOf,
  planPriceLabels,
  planTrialDays,
  rate,
  trialEligible,
  stateName,
} from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { Check } from "lucide-react";
import { UsageMeter } from "@/components/usage-meter";
import { Badge, Card, CardBody, CardHeader, formatDate, inputClass, PageHeader, table } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { hidePlanPurchases } from "@/lib/native-app";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
import { cancelSubscriptionAction, changePlanAction, resumeEmailAction, saveBillingDetailsAction, setEmailCapAction, setStorageLimitAction, subscribeAction } from "./actions";
import { AgencyBillingFields } from "./billing-fields";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

export const metadata = { title: "Plan & usage" };

const fmt = (n: number | null, unit: string) => (n === null ? `Unlimited ${unit}` : `${n.toLocaleString("en-IN")} ${unit}`);

export default async function UsagePage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ billing?: string; month?: string }> }) {
  const { agencyId } = await params;
  const { billing: returned, month: monthParam } = await searchParams;
  const emailMonth = parseUsageMonth(monthParam);
  const thisMonth = emailMonth.getTime() === startOfUtcMonth().getTime();
  // Usage is the same for every role: started while the access check runs (RLS applies).
  const usageLoad = startLoading(
    asUser(async (tx) => ({
      usage: await getAgencyUsage(tx, agencyId),
      email: await emailUsageByAccount(tx, { agencyId }, emailMonth),
      storage: await agencyStorage(tx, agencyId),
      emailNow: thisMonth ? null : await emailUsageByAccount(tx, { agencyId }),
    })),
  );
  const access = await requireAgencySection(agencyId, "usage");
  const canBill = access.role === "owner" || access.role === "platform_admin";
  const canCap = access.permissions.includes("saas_plans.manage");
  const [{ usage, email, emailNow, storage }, { subscription, billingProfile, invoices, pause }] = await Promise.all([
    usageLoad(),
    canBill
      ? asUser(async (tx) => ({
          subscription: await getAgencySubscription(tx, agencyId),
          billingProfile: await getAgencyBillingProfile(tx, agencyId),
          invoices: await listAgencyInvoices(tx, agencyId),
          pause: await getAgencyBillingPause(tx, agencyId),
        }))
      : { subscription: null, billingProfile: null, invoices: [], pause: null },
  ]);
  const billing = billingConfig() !== null;
  // In the iPhone app: what the plan includes and how much is used, but no prices, plans to buy or ways to pay.
  const noPlans = await hidePlanPurchases();
  const prices = planPriceLabels();
  // Free trials (PLATFORM_PLAN_TRIALS): one per agency.
  const trials = canBill && trialEligible(subscription) ? planTrialDays() : {};
  const inTrial = !!subscription?.trialEndsAt && subscription.trialEndsAt.getTime() > Date.now() && subscription.status === "active";
  const subscribed = subscription && (subscription.status === "active" || subscription.status === "past_due");
  const until = subscription?.currentPeriodEnd ? new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" }).format(subscription.currentPeriodEnd) : null;
  const plan = planOf(usage.plan);
  const usedBytes = (r: (typeof storage)[number]) => r.libraryBytes + r.contactBytes;
  const totalStored = storage.reduce((a, r) => a + usedBytes(r), 0);
  const archivedStored = storage.reduce((a, r) => a + r.archivedBytes, 0);
  const gb = (bytes: number | null) => (bytes === null ? "" : String(Math.round((bytes / 1024 ** 3) * 100) / 100));
  const month = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(usage.periodStart);
  const m = (k: keyof typeof usage.metered) => usage.metered[k] ?? 0;
  // The plan's email allowance counts built-in (Amazon SES) sends; a client's own SMTP server doesn't count.
  const builtinSent = (emailNow ?? email).reduce((n, r) => n + r.sent, 0);
  const fmtMonth = (d: Date) => new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  const months = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(usage.periodStart.getUTCFullYear(), usage.periodStart.getUTCMonth() - i, 1)));
  const ym = (d: Date) => d.toISOString().slice(0, 7);

  return (
    <>
      <PageHeader
        title="Plan & usage"
        description="What your plan includes and how much of it you're using."
        actions={<Badge tone="brand">{plan.label} plan</Badge>}
      />
      {pause ? (
        // ASR's billing paused the agency for a failed renewal (docs/HIERARCHY.md "Paused for a failed payment").
        <div role="alert" className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-ink">
          <p className="min-w-0 flex-1">
            <span className="font-semibold">
              Payment failed on {new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" }).format(pause.pausedAt)}.
            </span>{" "}
            Your client accounts are paused{noPlans ? "." : " until it's paid; they open again as soon as the payment goes through."}
            {pause.payUrl || noPlans ? null : " Pay from your provider's email, or update your payment method there."}
          </p>
          {pause.payUrl && !noPlans ? (
            <a href={pause.payUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("primary")}>
              Pay now
            </a>
          ) : null}
        </div>
      ) : null}
      {canBill && returned === "success" ? (
        <div role="status" className="mb-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-ink">
          {subscribed ? `Payment received. You're on the ${plan.label} plan. Thank you!` : "Payment received. Your plan switches on as soon as the provider confirms it (usually under a minute)."}
        </div>
      ) : canBill && (returned === "pending" || returned === "failed") ? (
        <div role="status" className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
          {returned === "pending"
            ? "We couldn't confirm the payment yet. If you paid, your plan switches on within a few minutes; refresh this page shortly."
            : "The payment didn't go through, so you haven't been charged. You can try again below."}
        </div>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Account limits" description="Across the agency and all client accounts." />
          <CardBody className="space-y-5">
            <UsageMeter label="Client accounts" used={usage.counts.subAccounts} limit={plan.subAccounts} />
            <UsageMeter
              label="People (agency and client accounts)"
              used={usage.counts.seats + usage.counts.pendingInvites}
              limit={plan.seats}
              hint={`Everyone who can sign in to the agency or any client account${usage.counts.pendingInvites ? `, plus ${usage.counts.pendingInvites} pending ${usage.counts.pendingInvites === 1 ? "invitation" : "invitations"}` : ""}.`}
            />
            <UsageMeter label="Contacts" used={usage.counts.contacts} limit={plan.contacts} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={`Messages & AI · ${month}`} description="Resets on the 1st of each month." />
          <CardBody className="space-y-5">
            <UsageMeter label="Built-in emails" used={builtinSent} limit={plan.email} />
            <UsageMeter label="SMS" used={m("sms")} limit={plan.sms} />
            <UsageMeter label="WhatsApp" used={m("whatsapp")} limit={plan.whatsapp} />
            <UsageMeter
              label="AI requests"
              used={m("ai_requests")}
              limit={plan.ai_requests}
              hint={m("ai_tokens") ? `${m("ai_tokens").toLocaleString("en-IN")} tokens on your own AI keys.` : undefined}
            />
          </CardBody>
        </Card>
      </div>

      {canBill && subscription && subscription.status !== "pending" ? (
        <Card className="mt-6">
          <CardHeader
            title="Subscription"
            description={
              subscription.status === "active"
                ? inTrial
                  ? `${PLANS[subscription.plan as "starter"].label} plan · free trial until ${until ?? formatDate(subscription.trialEndsAt!)}. Your first payment is on that day.`
                  : `${PLANS[subscription.plan as "starter"].label} plan${until ? ` · renews ${until}` : ""}${
                      subscription.pendingPlan ? `. Switches to ${PLANS[subscription.pendingPlan as "starter"].label} at the renewal` : ""
                    }`
                : subscription.status === "past_due"
                  ? noPlans ? "Your last payment didn't go through, so your client accounts are paused." : "Your last payment didn't go through, so your client accounts are paused. Pay it (or update your payment method with the provider) to open them again."
                  : `Cancelled${until ? ` · ended ${until}` : ""}. You're on the Free plan.`
            }
            actions={
              <Badge tone={subscription.status === "active" ? "success" : subscription.status === "past_due" ? "warning" : "neutral"}>
                {inTrial ? "Free trial" : subscription.status === "past_due" ? "Payment due" : subscription.status[0]!.toUpperCase() + subscription.status.slice(1)}
              </Badge>
            }
          />
          {subscribed && billing ? (
            <CardBody className="flex flex-wrap gap-2">
              {subscription.status === "active" && !inTrial && !noPlans
                ? (subscription.pendingPlan ? [subscription.plan as "starter"] : PAID_PLANS.filter((k) => k !== subscription.plan)).map((k) => {
                    const up = k === "pro" && subscription.plan === "starter";
                    const undo = k === subscription.plan;
                    return (
                      <ActionForm key={k} action={changePlanAction.bind(null, agencyId, k)}>
                        <SubmitButton variant={up ? "primary" : "secondary"} size="sm">
                          {undo ? `Stay on ${PLANS[k].label}` : up ? `Upgrade to ${PLANS[k].label} now` : `Switch to ${PLANS[k].label} at renewal`}
                        </SubmitButton>
                      </ActionForm>
                    );
                  })
                : null}
              <ActionForm action={cancelSubscriptionAction.bind(null, agencyId)}>
                <SubmitButton variant="secondary" size="sm">Cancel subscription</SubmitButton>
              </ActionForm>
            </CardBody>
          ) : null}
        </Card>
      ) : null}

      {canBill ? (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="Billing details"
              description="On your GST invoices."
              actions={
                <FormDialog
                  trigger="Edit"
                  triggerVariant="secondary"
                  title="Billing details"
                  description="Changes apply to your next invoices."
                  action={saveBillingDetailsAction.bind(null, agencyId)}
                  submitLabel="Save"
                >
                  <AgencyBillingFields profile={billingProfile} agencyName={access.agency.name} />
                </FormDialog>
              }
            />
            <CardBody className="space-y-1 text-sm">
              {billingProfile ? (
                <>
                  <p className="font-medium text-ink">{billingProfile.legalName}</p>
                  {billingProfile.address ? <p className="whitespace-pre-line text-muted">{billingProfile.address}</p> : null}
                  <p className="text-muted">
                    {stateName(billingProfile.stateCode)}
                    {billingProfile.gstin ? ` · GSTIN ${billingProfile.gstin}` : " · No GSTIN"}
                  </p>
                </>
              ) : (
                <p className="text-muted">Not added yet. They&apos;re asked for when you first pay; add them now with Edit.</p>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Invoices" description="A GST invoice for every payment." />
            <CardBody>
              {invoices.length === 0 ? (
                <p className="text-sm text-muted">No invoices yet. A GST invoice for each payment to ASR shows here.</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {invoices.map((inv) => (
                    <li data-click-row="" key={inv.id} className="flex items-center justify-between gap-3 py-2">
                      <RowLink href={`/agency/${agencyId}/usage/invoices/${inv.id}`} className="font-medium text-ink hover:underline">
                        {inv.number}
                      </RowLink>
                      <span className="text-muted">
                        {formatDate(inv.issuedAt)} · {formatMoney(inv.total, inv.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {noPlans ? null : <>
      <h2 className="mt-10 mb-4 text-base font-semibold text-ink">Plans</h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLAN_KEYS.map((key) => {
          const p = PLANS[key];
          const current = key === usage.plan;
          return (
            <Card key={key} className={cn("p-5", current && "ring-2 ring-brand")}>
              <div className="mb-3 flex items-center justify-between">
                <p className="font-semibold text-ink">{p.label}</p>
                {current ? <Badge tone="brand">Current</Badge> : null}
              </div>
              {(PAID_PLANS as readonly string[]).includes(key) && prices[key as "starter"] ? (
                <p className="-mt-1 mb-3 text-lg font-semibold text-ink">{prices[key as "starter"]}</p>
              ) : null}
              {trials[key as "starter"] && billing && !subscribed ? (
                <p className="-mt-2 mb-3 text-sm font-medium text-success">{trials[key as "starter"]}-day free trial</p>
              ) : null}
              <ul className="space-y-1.5 text-sm text-muted">
                {[
                  fmt(p.subAccounts, p.subAccounts === 1 ? "client account" : "client accounts"),
                  fmt(p.seats, "team members"),
                  fmt(p.contacts, "contacts"),
                  `${fmt(p.email, "emails")} / month`,
                  `${fmt(p.ai_requests, "AI requests")} / month`,
                ].map((line) => (
                  <li key={line} className="flex gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-brand" />
                    {line}
                  </li>
                ))}
              </ul>
              {canBill && billing && !subscribed && !current && (PAID_PLANS as readonly string[]).includes(key) ? (
                <div className="mt-4">
                  <FormDialog
                    trigger={trials[key as "starter"] ? `Start free trial` : `Upgrade to ${p.label}`}
                    triggerClassName="w-full"
                    plusIcon={false}
                    title={trials[key as "starter"] ? `${p.label}: ${trials[key as "starter"]}-day free trial` : `Upgrade to ${p.label}`}
                    description={
                      trials[key as "starter"]
                        ? `Your billing details for the GST invoice. Next, you set up your card or UPI mandate with our payment provider. Nothing is charged until the trial ends; cancel before then and you won't pay.`
                        : "Your billing details for the GST invoice. Next, you pay securely with our payment provider."
                    }
                    action={subscribeAction.bind(null, agencyId, key as "starter")}
                    submitLabel="Continue to payment"
                  >
                    <AgencyBillingFields profile={billingProfile} agencyName={access.agency.name} />
                  </FormDialog>
                </div>
              ) : null}
            </Card>
          );
        })}
      </div>
      <p className="mt-4 text-sm text-muted">
        {billing
          ? canBill
            ? "Payments are handled securely by our payment provider. You can cancel any time; your plan stays until the end of the paid period."
            : "Only agency owners can change the plan."
          : "To change plans, contact ASR."}
      </p>
      </>}

      <Card className="mt-8">
        <CardHeader
          title={`Built-in email · ${new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(emailMonth)}`}
          description="Per client account. Built-in sends count toward your plan's email allowance (emails through a client's own mail server don't). Sending pauses automatically above a 2% bounce rate or a 0.1% spam complaint rate (last 30 days, from 200 emails), and you get an email."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap gap-1 text-xs">
                {months.map((d) => (
                  <Link
                    key={ym(d)}
                    href={`/agency/${agencyId}/usage?month=${ym(d)}`}
                    className={cn("rounded px-2 py-1", ym(d) === ym(emailMonth) ? "bg-brand/10 text-brand" : "text-muted hover:text-ink")}
                  >
                    {fmtMonth(d)}
                  </Link>
                ))}
              </div>
              <a href={`/agency/${agencyId}/usage/email-csv?month=${ym(emailMonth)}`} className={buttonClass("secondary", "sm")}>
                Download CSV
              </a>
            </div>
          }
        />
        <CardBody className="overflow-x-auto">
          <table className={cn("w-full text-left text-sm", table.stack)}>
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Client account</th>
                <th className="py-2 pr-3 text-right font-medium">Sent</th>
                <th className="py-2 pr-3 text-right font-medium">Delivered</th>
                <th className="py-2 pr-3 text-right font-medium">Opened</th>
                <th className="py-2 pr-3 text-right font-medium">Bounce rate</th>
                <th className="py-2 pr-3 text-right font-medium">Complaint rate</th>
                <th className="py-2 pr-3 font-medium">Monthly limit</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {email.map((r) => (
                <tr key={r.subAccountId} className="border-t border-line max-sm:px-0">
                  <td className="py-2 pr-3 text-ink" data-main="">{r.name}{r.deleted ? <span className="block text-xs text-muted">Deleted</span> : null}</td>
                  <td className="py-2 pr-3 text-right tabular-nums" data-label="Sent">{r.sent.toLocaleString("en-IN")}</td>
                  <td className="py-2 pr-3 text-right tabular-nums" data-label="Delivered">
                    {r.delivered.toLocaleString("en-IN")}
                    {/* Sent = delivered + bounced + those the mail provider hasn't confirmed either way yet. */}
                    {r.sent - r.delivered - r.bounced > 0 ? (
                      <span className="block text-xs text-muted" title="Accepted for sending; no delivery or bounce report from the receiving server yet">
                        {(r.sent - r.delivered - r.bounced).toLocaleString("en-IN")} not confirmed
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums" data-label="Opened">{r.opened.toLocaleString("en-IN")}</td>
                  <td className={cn("py-2 pr-3 text-right tabular-nums", rate(r.bounced, r.sent) > 2 && "text-danger")} data-label="Bounce rate">{rate(r.bounced, r.sent)}%{r.bounced ? <span className="block text-xs text-muted">{r.bounced.toLocaleString("en-IN")} bounced</span> : null}</td>
                  <td className={cn("py-2 pr-3 text-right tabular-nums", rate(r.complained, r.sent) > 0.1 && "text-danger")} data-label="Complaint rate">{rate(r.complained, r.sent)}%</td>
                  <td className="py-2 pr-3" data-label="Monthly limit">
                    {r.deleted ? (
                      <span className="text-muted">—</span>
                    ) : canCap ? (
                      <ActionForm action={setEmailCapAction.bind(null, agencyId, r.subAccountId)} className="flex items-center gap-1">
                        <input
                          name="cap"
                          inputMode="numeric"
                          defaultValue={r.monthlyCap ?? ""}
                          placeholder="No limit"
                          aria-label={`Monthly email limit for ${r.name}`}
                          className={cn(inputClass, "h-8 w-28")}
                        />
                        <SubmitButton size="sm" variant="ghost">Save</SubmitButton>
                      </ActionForm>
                    ) : (
                      <span className="text-muted">{r.monthlyCap ? r.monthlyCap.toLocaleString("en-IN") : "No limit"}</span>
                    )}
                    {thisMonth && r.monthlyCap && r.sent >= r.monthlyCap ? <p className="mt-1 text-xs text-danger">Reached: built-in email stops until next month.</p> : null}
                  </td>
                  <td className="py-2" data-label="Status">
                    {r.pausedAt ? (
                      <div className="flex items-center gap-2">
                        <Badge tone="danger">Paused</Badge>
                        <ActionForm action={resumeEmailAction.bind(null, agencyId, r.subAccountId)}>
                          <SubmitButton size="sm" variant="secondary">Resume</SubmitButton>
                        </ActionForm>
                      </div>
                    ) : (
                      <Badge tone="success">Active</Badge>
                    )}
                    {r.pauseReason ? <p className="mt-1 text-xs text-muted">{r.pauseReason}</p> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>

      <Card className="mt-8">
        <CardHeader
          title="Storage"
          description="Everything each client account keeps: Library files and contacts' files. Archived Library files are kept too, but don't count. There's no limit unless you set one, here or on a client plan."
          actions={<p className="text-sm text-ink"><span className="font-semibold tabular-nums" data-testid="storage-total">{bytesLabel(totalStored)}</span> in total{archivedStored ? <span className="text-muted"> + {bytesLabel(archivedStored)} archived</span> : null}</p>}
        />
        <CardBody className="overflow-x-auto">
          <table className={cn("w-full text-left text-sm", table.stack)}>
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Client account</th>
                <th className="py-2 pr-3 text-right font-medium">Used</th>
                <th className="py-2 pr-3 text-right font-medium">Library</th>
                <th className="py-2 pr-3 text-right font-medium">Contact files</th>
                <th className="py-2 pr-3 text-right font-medium">Files</th>
                <th className="py-2 font-medium">Limit (GB)</th>
              </tr>
            </thead>
            <tbody>
              {storage.map((r) => {
                const limit = r.ownLimit ?? r.planLimit;
                const full = limit !== null && usedBytes(r) >= limit;
                return (
                  <tr key={r.subAccountId} className="border-t border-line max-sm:px-0">
                    <td className="py-2 pr-3 text-ink" data-main="">{r.name}</td>
                    <td className={cn("py-2 pr-3 text-right font-medium tabular-nums", full && "text-danger")} data-label="Used">
                      {bytesLabel(usedBytes(r))}
                      {limit !== null ? <span className="block text-xs font-normal text-muted">of {bytesLabel(limit)}</span> : null}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums" data-label="Library">
                      {bytesLabel(r.libraryBytes)}
                      {r.archivedBytes ? <span className="block text-xs text-muted">+ {bytesLabel(r.archivedBytes)} archived</span> : null}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums" data-label="Contact files">{bytesLabel(r.contactBytes)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums" data-label="Files">{r.files.toLocaleString("en-IN")}</td>
                    <td className="py-2" data-label="Limit (GB)">
                      {canCap ? (
                        <ActionForm action={setStorageLimitAction.bind(null, agencyId, r.subAccountId)} className="flex items-center gap-1">
                          <input name="gb" inputMode="decimal" defaultValue={gb(r.ownLimit)} placeholder={r.planLimit === null ? "No limit" : `${gb(r.planLimit)} (plan)`} aria-label={`Storage limit in GB for ${r.name}`} className={cn(inputClass, "h-8 w-28")} />
                          <SubmitButton size="sm" variant="ghost">Save</SubmitButton>
                        </ActionForm>
                      ) : (
                        <span className="text-muted">{limit === null ? "No limit" : gb(limit)}</span>
                      )}
                      {full ? <p className="mt-1 text-xs text-danger">Reached: new files are refused.</p> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </>
  );
}
