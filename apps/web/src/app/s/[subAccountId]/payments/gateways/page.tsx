import { listPaymentAccounts, PAYMENT_PROVIDERS, PAYPAL_CURRENCIES, PROVIDER_KEYS, type ProviderKey } from "@asr/core";
import { FileText, PlugZap } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { ButtonLink, Card, CardBody, EmptyState, Field, PageHeader, SelectField } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { connectAccountAction, disconnectAccountAction } from "../actions";
import { GatewayLogo } from "../gateway-logo";
import { GatewayManage } from "../gateway-manage";
import { GATEWAY_SETUP, isHostedGateway, picksMode } from "../gateway-setup";
import { PaymentsTabs } from "../payments-tabs";

export const metadata = { title: "Connect Gateway" };

/** The key fields of a gateway's Connect form (also Manage → Replace keys). */
function KeyFields({ p, testMode, publishableKey }: { p: ProviderKey; testMode: boolean | null; publishableKey?: string | null }) {
  const g = GATEWAY_SETUP[p];
  const hosted = isHostedGateway(p);
  const stripe = p === "stripe";
  // Stripe that's already connected: the publishable key can be added on its own.
  const keepSecret = stripe && testMode !== null;
  return (
    <>
      {picksMode(p) ? (
        <SelectField label="Mode" name="mode" defaultValue={testMode === false ? "live" : "test"}>
          <option value="test">Test (sandbox: no real money)</option>
          <option value="live">Live</option>
        </SelectField>
      ) : null}
      {g.keyLabel ? <Field label={g.keyLabel} name="publicKey" required={!stripe} hint={stripe ? "opens the payment on your page" : undefined} defaultValue={publishableKey ?? undefined} placeholder={g.keyPlaceholder} autoComplete="off" /> : null}
      <Field label={g.secretLabel} name="secret" type="password" required={!keepSecret} hint={keepSecret ? "leave empty to keep the current one" : undefined} autoComplete="off" placeholder={g.secretPlaceholder} />
      {p === "instamojo" ? <Field label="Private salt" name="webhookSecret" type="password" required autoComplete="off" /> : null}
      {hosted ? null : p === "paypal" ? <Field label="Webhook ID" name="webhookSecret" hint="optional: we add the webhook for you" autoComplete="off" /> : <Field label="Webhook secret" name="webhookSecret" type="password" hint="recommended" autoComplete="off" />}
      {p === "paypal" ? (
        <p data-paypal-currencies className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-ink">
          PayPal takes {PAYPAL_CURRENCIES.join(", ")} here. It can&apos;t take INR or AED, so it isn&apos;t offered for products priced in them, and prices are never converted.
        </p>
      ) : null}
      <p className="text-xs text-muted">
        Keys are encrypted and only used to create checkouts and confirm payments. Money goes straight to your account.
        {hosted ? ` ${PAYMENT_PROVIDERS[p]} takes one-time payments here; use Razorpay, Stripe or PayPal for subscriptions and instalments.` : null}
      </p>
    </>
  );
}

function StatusPill({ connected }: { connected: boolean }) {
  return (
    <span
      data-gateway-status={connected ? "connected" : "not-connected"}
      className={
        connected
          ? "inline-flex items-center gap-1.5 rounded-full bg-success/10 px-2.5 py-0.5 text-xs font-medium text-success ring-1 ring-success/20 ring-inset"
          : "inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-muted ring-1 ring-line ring-inset"
      }
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {connected ? "Connected" : "Not connected"}
    </span>
  );
}

/**
 * Payments → Connect Gateway (docs/PAYMENTS.md "Tabs"): one card per gateway (logo, methods and region, status, and
 * Connect or Manage). Keys go into the account's own Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal; the same is on
 * the MCP tools `connect_payment_gateway`, `get_payment_gateway_status` and `disconnect_payment_gateway`.
 */
export default async function GatewaysPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  // Gateways are the account's settings: payments.manage alone (a sales closer) can't open them (RLS agrees).
  const manager = ctx.level === "platform_admin" || ctx.permissions.includes("settings.edit");
  const [origin, accounts] = await Promise.all([requestOrigin(), manager ? asUser((tx) => listPaymentAccounts(tx, subAccountId)) : Promise.resolve([])]);

  return (
    <>
      <PageHeader
        title="Payments"
        description="Connect your own payment gateway. Money goes straight to your account, and every sale creates or updates the contact."
        actions={
          <ButtonLink href={`/s/${subAccountId}/payments/documents`} variant="ghost">
            <FileText /> Proposals &amp; invoices
          </ButtonLink>
        }
      />
      <PaymentsTabs subAccountId={subAccountId} current="/gateways" />

      {!manager ? (
        <Card>
          <CardBody>
            <EmptyState icon={PlugZap} title="Only admins connect gateways">
              Ask an account owner or admin to connect Razorpay, Stripe or another gateway.
            </EmptyState>
          </CardBody>
        </Card>
      ) : (
        <section aria-labelledby="gateways-heading">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="gateways-heading" className="text-sm font-semibold text-ink">
              Payment gateways
            </h2>
            <p className="text-sm text-muted" data-gateways-summary>
              {accounts.length ? `${accounts.length} of ${PROVIDER_KEYS.length} connected` : "Connect one to start selling."}
            </p>
          </div>
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" data-gateways>
            {PROVIDER_KEYS.map((p) => {
              const acc = accounts.find((a) => a.provider === p);
              const g = GATEWAY_SETUP[p];
              const name = PAYMENT_PROVIDERS[p];
              const hosted = isHostedGateway(p);
              return (
                <li
                  key={p}
                  id={`gateway-${p}`}
                  data-gateway={p}
                  className="flex scroll-mt-24 flex-col rounded-xl border border-line bg-surface p-5 shadow-xs transition-shadow hover:shadow-sm"
                >
                  <div className="flex items-start gap-3">
                    <GatewayLogo provider={p} />
                    <div className="min-w-0 flex-1">
                      <h3 className="text-base font-semibold text-ink">{name}</h3>
                      <p className="mt-0.5 text-sm text-muted">{g.blurb}</p>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-1.5">
                    <StatusPill connected={!!acc} />
                    {acc ? (
                      <span
                        className={
                          acc.testMode
                            ? "inline-flex items-center rounded-full bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning ring-1 ring-warning/25 ring-inset"
                            : "inline-flex items-center rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand ring-1 ring-brand/20 ring-inset"
                        }
                      >
                        {acc.testMode ? "Test mode" : "Live"}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-xs text-muted">
                    {acc ? `Key ending ${acc.keyHint}` : hosted ? "One-time payments" : "One-time, subscriptions and instalments"}
                    {acc && !hosted && !acc.hasWebhookSecret ? <span className="text-warning"> · {p === "paypal" ? "webhook" : "webhook secret"} missing</span> : null}
                    {acc && p === "stripe" && !acc.publicKey ? <span className="text-warning"> · add the publishable key to take payments on your page</span> : null}
                  </p>
                  <div className="mt-auto pt-5">
                    {acc ? (
                      <GatewayManage
                        name={name}
                        keyHint={acc.keyHint}
                        testMode={!!acc.testMode}
                        help={g.help}
                        webhookUrl={`${origin}/api/payments/webhook/${p}/${subAccountId}`}
                        events={g.events}
                        popup={g.popup}
                        missingSecret={!hosted && !acc.hasWebhookSecret}
                        replace={connectAccountAction.bind(null, subAccountId, p)}
                        disconnect={disconnectAccountAction.bind(null, subAccountId, p)}
                      >
                        <KeyFields p={p} testMode={!!acc.testMode} publishableKey={p === "stripe" ? acc.publicKey : null} />
                      </GatewayManage>
                    ) : (
                      <FormDialog
                        trigger="Connect"
                        triggerLabel={`Connect ${name}`}
                        triggerClassName="w-full"
                        plusIcon={false}
                        title={`Connect ${name}`}
                        description={g.help}
                        action={connectAccountAction.bind(null, subAccountId, p)}
                        submitLabel="Check and save"
                      >
                        <KeyFields p={p} testMode={null} />
                      </FormDialog>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
