import { priceLabel, type SaasProduct } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Badge, Card, CardBody, CardHeader, SelectField } from "@/components/ui";
import { setGraceDaysAction } from "./actions";

/**
 * SaaS mode: what the agency sells. The products live in the agency's own workspace (its payment
 * keys are there); this lists them with their checkout links and the grace period for failed payments.
 */
export function SellClientAccounts({
  agencyId,
  origin,
  workspaces,
  products,
  graceDays,
  canManage,
}: {
  agencyId: string;
  origin: string;
  workspaces: { id: string; name: string }[];
  products: SaasProduct[];
  graceDays: number;
  canManage: boolean;
}) {
  const home = workspaces[0];
  return (
    <Card className="mt-8">
      <CardHeader
        title="Sell client accounts"
        description="A product that sells a client plan creates the client's account when it's paid. On a subscription or instalments, the account is paused when payments stop and comes back when they restart."
        actions={
          home ? (
            <Link href={`/s/${home.id}/payments`} className="text-sm font-medium text-brand hover:underline">
              New product in {home.name} →
            </Link>
          ) : null
        }
      />
      <CardBody className="space-y-5">
        {!home ? (
          <p className="text-sm text-muted">
            First create your agency&apos;s own workspace (Client accounts → New client account → Kind: Our own workspace) and connect Razorpay or Stripe in its
            Payments page. Products that sell client plans live there, so buyers pay into your account.
          </p>
        ) : products.length === 0 ? (
          <p className="text-sm text-muted">
            No products sell a client plan yet. In {home.name} → Payments, create a product and pick a client plan under &ldquo;Sells a client plan&rdquo;. Pick a
            subscription to charge monthly or yearly, with an optional free trial.
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {products.map((p) => (
              <li key={p.id} className="p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{p.name}</span>
                  <Badge tone="brand">{p.plan_name ?? "Plan removed"}</Badge>
                  {p.status !== "active" ? <Badge>Archived</Badge> : null}
                  {p.trial_days ? <Badge tone="success">{p.trial_days}-day free trial</Badge> : null}
                  {p.billing !== "one_time" ? <span className="text-xs text-muted">{p.live_accounts} live {p.live_accounts === 1 ? "account" : "accounts"}</span> : null}
                </div>
                <p className="mt-1 text-sm text-muted">
                  {priceLabel(p.amount, p.currency, { billing: p.billing, interval: p.billing_interval, intervalCount: p.billing_interval_count, instalmentCount: p.instalment_count })}
                  {" · "}
                  <Link href={`/s/${p.sub_account_id}/payments`} className="hover:underline">
                    {p.sub_account_name}
                  </Link>
                </p>
                {p.status === "active" ? <CopyLink url={`${origin}/pay/${p.id}`} /> : null}
              </li>
            ))}
          </ul>
        )}

        <div className="rounded-lg bg-surface-muted p-4 text-sm text-muted">
          <p className="font-medium text-ink">When payments stop</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li>
              A failed payment: the account is paused straight away (recommended), or keeps working for the grace period you pick while Razorpay or Stripe
              retries. The buyer is emailed a link to pay.
            </li>
            <li>A cancelled subscription: paused when the paid period ends.</li>
            <li>Paused accounts are closed to the client&apos;s team; you and your staff can still open them. A payment brings the account back.</li>
            <li>You can pause or resume any client account by hand on Client accounts.</li>
          </ul>
        </div>

        {canManage ? (
          <ActionForm action={setGraceDaysAction.bind(null, agencyId)} successMessage="Saved" className="flex flex-wrap items-end gap-3">
            <SelectField label="After a failed payment" name="graceDays" defaultValue={String(graceDays)} className="w-72">
              {graceOptions(graceDays).map((d) => (
                <option key={d} value={d}>
                  {graceLabel(d)}
                </option>
              ))}
            </SelectField>
            <SubmitButton variant="secondary">Save</SubmitButton>
            {graceDays > 0 ? (
              <p className="basis-full text-xs text-muted">
                Your setting: client accounts keep working for {graceDays} {graceDays === 1 ? "day" : "days"} after a failed payment. New agencies start on &quot;Pause straight away&quot;.
              </p>
            ) : null}
          </ActionForm>
        ) : (
          <p className="text-sm text-muted">After a failed payment: {graceLabel(graceDays)}.</p>
        )}
      </CardBody>
    </Card>
  );
}

const GRACE_CHOICES = [0, 1, 3, 7, 14, 30];

/** The choices, plus the agency's current value if it was set to something else before. */
function graceOptions(current: number): number[] {
  return GRACE_CHOICES.includes(current) ? GRACE_CHOICES : [...GRACE_CHOICES, current].sort((a, b) => a - b);
}

export function graceLabel(days: number): string {
  return days === 0 ? "Pause straight away (recommended)" : `Keep working for ${days} ${days === 1 ? "day" : "days"}, then pause`;
}
