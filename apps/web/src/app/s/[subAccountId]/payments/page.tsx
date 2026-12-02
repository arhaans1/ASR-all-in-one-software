import { canManage, CURRENCIES, formatMoney, listClientPlans, listCommunities, listCourses, listOrders, listPaymentAccounts, listProducts, PAYMENT_PROVIDERS } from "@asr/core";
import { CreditCard } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, EmptyState, Field, PageHeader, SelectField, table } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { connectAccountAction, createProductAction, disconnectAccountAction, setProductStatusAction } from "./actions";

export const metadata = { title: "Payments" };
const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });
const STATUS_TONE = { paid: "success", pending: "warning", failed: "danger", refunded: "neutral" } as const;

export default async function PaymentsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  const manager = canManage(ctx.level);
  const origin = await requestOrigin();
  const sellsPlans = manager && ctx.subAccount.kind === "internal";
  const { accounts, items, recent, courseList, communityList, clientPlans } = await asUser(async (tx) => ({
    accounts: manager ? await listPaymentAccounts(tx, subAccountId) : [],
    items: await listProducts(tx, subAccountId),
    recent: await listOrders(tx, subAccountId, { limit: 50 }),
    courseList: manager ? await listCourses(tx, subAccountId).catch(() => []) : [],
    communityList: manager ? await listCommunities(tx, subAccountId).catch(() => []) : [],
    clientPlans: sellsPlans ? await listClientPlans(tx, ctx.agency.id) : [],
  }));
  const connected = new Set(accounts.map((a) => a.provider));
  const paid = recent.filter((o) => o.status === "paid");

  const newProduct = manager ? (
    <FormDialog trigger="New product" title="New product" description="A one-time payment. Share its checkout link or use it as a button link on your pages." action={createProductAction.bind(null, subAccountId)} submitLabel="Create product">
      <Field label="Name" name="name" required placeholder="e.g. Teeth whitening session" />
      <Field label="Description" name="description" hint="optional" />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Price" name="price" type="number" min={1} step="0.01" required placeholder="4999" />
        <SelectField label="Currency" name="currency" defaultValue="INR">
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </SelectField>
      </div>
      <SelectField label="Collect with" name="provider" defaultValue={accounts[0]?.provider ?? "razorpay"}>
        <option value="razorpay">Razorpay{connected.has("razorpay") ? "" : " (not connected yet)"}</option>
        <option value="stripe">Stripe{connected.has("stripe") ? "" : " (not connected yet)"}</option>
      </SelectField>
      <Field label="Tag buyers" name="tags" hint="comma-separated" placeholder="whitening-customer" />
      {courseList.length ? (
        <SelectField label="Gives access to course" name="courseId" defaultValue="">
          <option value="">No course</option>
          {courseList.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </SelectField>
      ) : null}
      {communityList.length ? (
        <SelectField label="Gives access to community" name="communityId" defaultValue="">
          <option value="">No community</option>
          {communityList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </SelectField>
      ) : null}
      {clientPlans.length ? (
        <SelectField label="Sells a client plan" name="saasPlanId" defaultValue="">
          <option value="">No (a normal product)</option>
          {clientPlans.map((p) => <option key={p.id} value={p.id}>{p.name}: a paid checkout creates a client account on this plan</option>)}
        </SelectField>
      ) : null}
      <Field label="Thank-you message" name="successMessage" hint="optional" />
      <Field label="Or send buyers to" name="redirectUrl" hint="optional" placeholder="https://…" />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader title="Payments" description="Take payments into your own Razorpay or Stripe account. Every sale creates or updates the contact." actions={newProduct} />

      {manager ? (
        <div className="mb-6 grid gap-4 md:grid-cols-2">
          {(["razorpay", "stripe"] as const).map((p) => {
            const acc = accounts.find((a) => a.provider === p);
            return (
              <Card key={p}>
                <CardHeader
                  title={PAYMENT_PROVIDERS[p]}
                  description={acc ? `Connected · key ending ${acc.keyHint}` : p === "razorpay" ? "UPI, cards and netbanking (India)." : "Cards worldwide."}
                  actions={acc ? <Badge tone={acc.testMode ? "warning" : "success"}>{acc.testMode ? "Test mode" : "Live"}</Badge> : null}
                />
                <CardBody className="space-y-3 text-sm">
                  {acc ? (
                    <>
                      <p className="text-muted">Webhook URL (add it in your {PAYMENT_PROVIDERS[p]} dashboard so payments confirm even if the buyer closes the tab):</p>
                      <CopyLink url={`${origin}/api/payments/webhook/${p}/${subAccountId}`} />
                      <ActionForm action={disconnectAccountAction.bind(null, subAccountId, p)}>
                        <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                      </ActionForm>
                    </>
                  ) : null}
                  <FormDialog
                    trigger={acc ? "Replace keys" : `Connect ${PAYMENT_PROVIDERS[p]}`}
                    triggerVariant={acc ? "secondary" : "primary"}
                    title={`Connect ${PAYMENT_PROVIDERS[p]}`}
                    description={p === "razorpay" ? "Razorpay dashboard → Account & Settings → API keys. Test keys work for trying it out." : "Stripe dashboard → Developers → API keys. Use a restricted key with Checkout Sessions write access if you prefer."}
                    action={connectAccountAction.bind(null, subAccountId, p)}
                    submitLabel="Check and save"
                  >
                    {p === "razorpay" ? <Field label="Key id" name="publicKey" required placeholder="rzp_live_…" autoComplete="off" /> : null}
                    <Field label={p === "razorpay" ? "Key secret" : "Secret key"} name="secret" type="password" required autoComplete="off" placeholder={p === "stripe" ? "sk_live_…" : undefined} />
                    <Field label="Webhook secret" name="webhookSecret" type="password" hint="recommended" autoComplete="off" />
                    <p className="text-xs text-muted">Keys are encrypted and only used to create checkouts and confirm payments. Money goes straight to your account.</p>
                  </FormDialog>
                </CardBody>
              </Card>
            );
          })}
        </div>
      ) : null}

      <Card className="mb-6">
        <CardHeader title="Products" description={paid.length ? `${paid.length} recent ${paid.length === 1 ? "sale" : "sales"} · ${formatMoney(paid.reduce((s, o) => s + o.amount, 0), paid[0]!.currency)}` : undefined} />
        {items.length === 0 ? (
          <CardBody>
            <EmptyState icon={CreditCard} title="No products yet" action={newProduct}>Add something to sell, then share its checkout link.</EmptyState>
          </CardBody>
        ) : (
          <div className="overflow-x-auto"><table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Product</th>
                <th className={table.th}>Price</th>
                <th className={table.th}>Sales</th>
                <th className={table.th}>Checkout link</th>
                <th className={table.th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className={table.row}>
                  <td className={table.td}>
                    <span className="font-medium text-ink">{p.name}</span>
                    {p.status === "archived" ? <Badge className="ml-2">Archived</Badge> : null}
                    {!connected.has(p.provider as "razorpay") && manager ? <Badge tone="warning" className="ml-2">Connect {PAYMENT_PROVIDERS[p.provider as "razorpay"]}</Badge> : null}
                  </td>
                  <td className={table.td}>{formatMoney(p.amount, p.currency)}</td>
                  <td className={table.td}>{p.sales} · {formatMoney(p.revenue, p.currency)}</td>
                  <td className={table.td}><CopyLink url={`${origin}/pay/${p.id}`} /></td>
                  <td className={`${table.td} text-right`}>
                    {manager ? (
                      <ActionForm action={setProductStatusAction.bind(null, subAccountId, p.id, p.status === "active" ? "archived" : "active")}>
                        <SubmitButton variant="ghost" size="sm">{p.status === "active" ? "Archive" : "Restore"}</SubmitButton>
                      </ActionForm>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>

      <Card>
        <CardHeader title="Recent orders" />
        {recent.length === 0 ? (
          <CardBody><p className="text-sm text-muted">No orders yet.</p></CardBody>
        ) : (
          <div className="overflow-x-auto"><table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>When</th>
                <th className={table.th}>Buyer</th>
                <th className={table.th}>Product</th>
                <th className={table.th}>Amount</th>
                <th className={table.th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((o) => (
                <tr key={o.id} className={table.row}>
                  <td className={`${table.td} whitespace-nowrap text-muted`}>{TIME.format(o.createdAt)}</td>
                  <td className={table.td}>
                    {o.contactId ? (
                      <Link href={`/s/${subAccountId}/contacts/${o.contactId}`} className="font-medium text-ink hover:underline">{o.customer.name || o.customer.email}</Link>
                    ) : (
                      <span>{o.customer.name || o.customer.email}</span>
                    )}
                  </td>
                  <td className={table.td}>{o.productName}</td>
                  <td className={table.td}>{formatMoney(o.amount, o.currency)}</td>
                  <td className={table.td}><Badge tone={STATUS_TONE[o.status as "paid"] ?? "neutral"}>{o.status[0]!.toUpperCase() + o.status.slice(1)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}
