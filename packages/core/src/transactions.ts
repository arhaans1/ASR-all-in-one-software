import { creditNotes, invoices, orders, refunds, subscriptions, type UserTx } from "@asr/db";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { toCsv } from "./contacts";
import { datePreset, resolveDateFilter } from "./date-range";
import { formatMoney } from "./payments";

/**
 * Payments → Transactions (docs/PAYMENTS.md "Transactions"): every sale, subscription or instalment charge, refund
 * and failed recurring payment of a client account in one list, newest first. Read as the signed-in person (RLS on
 * orders, refunds, subscriptions and subscription_payment_failures applies to each part).
 */
export const TRANSACTION_TYPES = {
  sale: "Sale",
  subscription: "Subscription payment",
  instalment: "Instalment",
  refund: "Refund",
  failed: "Failed payment",
} as const;
export type TransactionType = keyof typeof TRANSACTION_TYPES;

export const TRANSACTION_STATUSES = {
  paid: "Paid",
  partly_refunded: "Partly refunded",
  refunded: "Refunded",
  pending: "Pending",
  failed: "Failed",
  resolved: "Paid later",
} as const;
export type TransactionStatus = keyof typeof TRANSACTION_STATUSES;

export type Transaction = {
  /** What the row is: an order (sale, subscription or instalment charge, or a failed checkout payment), a refund, or a
   *  failed recurring payment the provider reported. */
  kind: "order" | "refund" | "failure";
  id: string;
  /** The order it belongs to (the row itself for orders, the refunded order for refunds; null for failures). */
  orderId: string | null;
  type: TransactionType;
  status: TransactionStatus;
  at: Date;
  /** Minor units (paise); refunds are positive here and shown as money going out. */
  amount: number;
  currency: string;
  provider: string;
  productId: string | null;
  productName: string;
  customer: { name?: string; email?: string; phone?: string };
  contactId: string | null;
  /** The provider's payment id (orders), refund id (refunds) or null. */
  paymentId: string | null;
  /** The provider's checkout / link / subscription reference. */
  reference: string | null;
  subscriptionSeq: number | null;
  subscriptionTotal: number | null;
  refundedAmount: number;
  quantity: number;
  /** A refund's reason or error, or why a recurring payment failed. */
  note: string | null;
  /** The order's GST invoice, or the refund's credit note (null: none). */
  document: { kind: "invoice" | "credit_note"; id: string; number: string; cancelled: boolean } | null;
};

// A real calendar day (2026-02-31 and 2026-13-99 are refused before they reach the database).
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  });
export const transactionFilter = z.object({
  q: z.string().trim().max(200).optional(),
  /** A preset such as "this_week" or "30d" (date-range.ts), instead of from / to. */
  range: z.preprocess((v) => datePreset(v) ?? undefined, z.string().optional()),
  from: day.optional(),
  to: day.optional(),
  type: z.enum(Object.keys(TRANSACTION_TYPES) as [TransactionType, ...TransactionType[]]).optional(),
  status: z.enum(Object.keys(TRANSACTION_STATUSES) as [TransactionStatus, ...TransactionStatus[]]).optional(),
  productId: z.uuid().optional(),
  provider: z.string().max(30).optional(),
});
export type TransactionFilter = z.infer<typeof transactionFilter>;

/** Reads the filter from an address's query (unknown or bad values are dropped, not errors). */
export function parseTransactionFilter(input: Record<string, string | string[] | undefined>): TransactionFilter {
  const one = (k: string) => {
    const v = input[k];
    const s = (Array.isArray(v) ? v[0] : v)?.trim();
    return s ? s : undefined;
  };
  const out: TransactionFilter = {};
  for (const key of ["q", "range", "from", "to", "type", "status", "productId", "provider"] as const) {
    const parsed = transactionFilter.shape[key].safeParse(one(key === "productId" ? "product" : key === "provider" ? "gateway" : key));
    if (parsed.success && parsed.data !== undefined) (out as Record<string, string>)[key] = parsed.data;
  }
  if (out.range === "all") delete out.range;
  // "Any time" and a preset leave out dates left over in the address.
  if (datePreset(one("range"))) {
    delete out.from;
    delete out.to;
  }
  return out;
}

/** The filter as an address query (the same keys the page reads), without empty values. */
export function transactionQuery(f: TransactionFilter, extra: Record<string, string | number | undefined> = {}): string {
  const p = new URLSearchParams();
  const put = (k: string, v: string | number | undefined) => v !== undefined && v !== "" && p.set(k, String(v));
  put("q", f.q);
  put("range", f.range);
  put("from", f.from);
  put("to", f.to);
  put("type", f.type);
  put("status", f.status);
  put("product", f.productId);
  put("gateway", f.provider);
  for (const [k, v] of Object.entries(extra)) put(k, v);
  return p.toString();
}

const likeEscape = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The three sources as one set of rows (t), filtered by the account; the caller adds the filter and the order. */
function unioned(subAccountId: string): SQL {
  return sql`(
    select 'order'::text as kind, o.id, o.id as order_id,
      case when o.status = 'failed' then 'failed'
           when o.subscription_id is null then 'sale'
           when s.billing = 'instalments' then 'instalment'
           else 'subscription' end as type,
      case when o.status = 'paid' and o.refunded_amount > 0 then 'partly_refunded' else o.status end as status,
      coalesce(o.paid_at, o.created_at) as at, o.amount, o.currency, o.provider, o.product_id, o.product_name,
      o.customer, o.contact_id, o.provider_payment_id as payment_id, o.provider_ref as reference,
      o.subscription_seq, s.total_count as subscription_total, o.refunded_amount, o.quantity, null::text as note,
      i.id as doc_id, i.number as doc_number, null::boolean as doc_cancelled
    from public.orders o
    left join public.subscriptions s on s.id = o.subscription_id and s.sub_account_id = o.sub_account_id
    left join public.invoices i on i.order_id = o.id
    where o.sub_account_id = ${subAccountId}
    union all
    select 'refund', r.id, r.order_id, 'refund',
      case r.status when 'succeeded' then 'refunded' when 'failed' then 'failed' else 'pending' end,
      r.created_at, r.amount, r.currency, o.provider, o.product_id, o.product_name,
      o.customer, o.contact_id, r.provider_refund_id, o.provider_payment_id,
      null::int, null::int, 0, 1, coalesce(r.error, r.reason),
      c.id, c.number, c.cancelled_at is not null
    from public.refunds r
    join public.orders o on o.id = r.order_id and o.sub_account_id = r.sub_account_id
    left join public.credit_notes c on c.refund_id = r.id
    where r.sub_account_id = ${subAccountId}
    union all
    select 'failure', f.id, null::uuid, 'failed',
      case when f.resolved_at is null then 'failed' else 'resolved' end,
      f.failed_at, f.amount, f.currency, f.provider, s.product_id, s.product_name,
      s.customer, coalesce(f.contact_id, s.contact_id), null::text, coalesce(s.provider_subscription_id, f.provider_ref),
      null::int, s.total_count, 0, 1, f.reason,
      null::uuid, null::text, null::boolean
    from public.subscription_payment_failures f
    join public.subscriptions s on s.id = f.subscription_id and s.sub_account_id = f.sub_account_id
    where f.sub_account_id = ${subAccountId}
  ) t`;
}

function where(f: TransactionFilter, timeZone: string): SQL {
  const parts: SQL[] = [];
  // Checkouts nobody paid for are noise: shown only when asked for (status Pending), as are pending refunds then.
  if (f.status) parts.push(sql`t.status = ${f.status}`);
  else parts.push(sql`not (t.kind = 'order' and t.status = 'pending')`);
  if (f.type) parts.push(sql`t.type = ${f.type}`);
  if (f.productId) parts.push(sql`t.product_id = ${f.productId}::uuid`);
  if (f.provider) parts.push(sql`t.provider = ${f.provider}`);
  // Days are the account's own (its time zone), both ends included.
  const dates = f.range ? resolveDateFilter(f, { tz: timeZone }) : f;
  if (dates.from) parts.push(sql`t.at >= (${dates.from}::date)::timestamp at time zone ${timeZone}`);
  if (dates.to) parts.push(sql`t.at < (${dates.to}::date + 1)::timestamp at time zone ${timeZone}`);
  if (f.q) {
    const like = likeEscape(f.q);
    parts.push(sql`(
      t.product_name ilike ${like} or t.customer->>'name' ilike ${like} or t.customer->>'email' ilike ${like}
      or t.customer->>'phone' ilike ${like} or t.payment_id ilike ${like} or t.reference ilike ${like}
      or t.id::text = ${f.q.toLowerCase()} or t.order_id::text = ${f.q.toLowerCase()}
    )`);
  }
  return sql.join(parts, sql` and `);
}

type Row = {
  kind: Transaction["kind"];
  id: string;
  order_id: string | null;
  type: TransactionType;
  status: TransactionStatus;
  at: string | Date;
  amount: number;
  currency: string;
  provider: string;
  product_id: string | null;
  product_name: string;
  customer: Transaction["customer"] | null;
  contact_id: string | null;
  payment_id: string | null;
  reference: string | null;
  subscription_seq: number | null;
  subscription_total: number | null;
  refunded_amount: number;
  quantity: number;
  note: string | null;
  doc_id: string | null;
  doc_number: string | null;
  doc_cancelled: boolean | null;
};

const toTransaction = (r: Row): Transaction => ({
  kind: r.kind,
  id: r.id,
  orderId: r.order_id,
  type: r.type,
  status: r.status,
  at: new Date(r.at),
  amount: Number(r.amount),
  currency: r.currency,
  provider: r.provider,
  productId: r.product_id,
  productName: r.product_name,
  customer: r.customer ?? {},
  contactId: r.contact_id,
  paymentId: r.payment_id,
  reference: r.reference,
  subscriptionSeq: r.subscription_seq,
  subscriptionTotal: r.subscription_total,
  refundedAmount: Number(r.refunded_amount),
  quantity: Number(r.quantity),
  note: r.note,
  document: r.doc_id && r.doc_number ? { kind: r.kind === "refund" ? "credit_note" : "invoice", id: r.doc_id, number: r.doc_number, cancelled: !!r.doc_cancelled } : null,
});

export type TransactionTotals = { currency: string; collected: number; refunded: number; count: number }[];

/**
 * One page of the account's transactions (newest first), how many match in all, and what the matching ones add up to
 * per currency (`collected`: sales and charges that went through, before refunds; `refunded`: refunds that went
 * through).
 */
export async function listTransactions(
  tx: UserTx,
  subAccountId: string,
  filter: TransactionFilter = {},
  opts: { limit?: number; offset?: number; timeZone?: string } = {},
): Promise<{ rows: Transaction[]; total: number; totals: TransactionTotals }> {
  const f = transactionFilter.parse(filter);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const w = where(f, opts.timeZone || "Asia/Kolkata");
  const from = unioned(subAccountId);
  const rows = await tx.execute<Row>(sql`select * from ${from} where ${w} order by t.at desc, t.id desc limit ${limit} offset ${offset}`);
  const sums = await tx.execute<{ currency: string; count: number; collected: number; refunded: number }>(sql`
    select t.currency, count(*)::int as count,
      coalesce(sum(t.amount) filter (where t.kind = 'order' and t.status in ('paid', 'partly_refunded', 'refunded')), 0)::bigint as collected,
      coalesce(sum(t.amount) filter (where t.kind = 'refund' and t.status = 'refunded'), 0)::bigint as refunded
    from ${from} where ${w} group by t.currency order by count(*) desc`);
  return {
    rows: [...rows].map(toTransaction),
    total: [...sums].reduce((s, r) => s + Number(r.count), 0),
    totals: [...sums].map((r) => ({ currency: r.currency, count: Number(r.count), collected: Number(r.collected), refunded: Number(r.refunded) })),
  };
}

/** The most rows one CSV export holds. */
export const TRANSACTIONS_CSV_MAX = 20000;

/** The filtered list as CSV rows (header first), dates in the account's time zone, amounts in major units. */
export async function transactionsCsvRows(tx: UserTx, subAccountId: string, filter: TransactionFilter, timeZone: string) {
  const out: (string | number | null)[][] = [
    ["Date", "Type", "Status", "Buyer", "Email", "Phone", "Product", "Amount", "Currency", "Gateway", "Payment ID", "Reference", "Order ID", "Note"],
  ];
  const stamp = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  for (let offset = 0; offset < TRANSACTIONS_CSV_MAX; offset += 500) {
    const { rows } = await listTransactions(tx, subAccountId, filter, { limit: 500, offset, timeZone });
    for (const t of rows) {
      out.push([
        stamp.format(t.at).replace(",", ""),
        TRANSACTION_TYPES[t.type],
        TRANSACTION_STATUSES[t.status],
        t.customer.name ?? "",
        t.customer.email ?? "",
        t.customer.phone ?? "",
        t.quantity > 1 ? `${t.productName} × ${t.quantity}` : t.productName,
        ((t.type === "refund" ? -1 : 1) * t.amount) / 100,
        t.currency,
        t.provider,
        t.paymentId,
        t.reference,
        t.orderId,
        t.note,
      ]);
    }
    if (rows.length < 500) break;
  }
  return out;
}

export function transactionsCsv(rows: (string | number | null)[][]) {
  return toCsv(rows);
}

/** "₹1,180.00" or "−₹295.00" for a refund. */
export function transactionMoney(t: Pick<Transaction, "type" | "amount" | "currency">) {
  return `${t.type === "refund" ? "−" : ""}${formatMoney(t.amount, t.currency)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One order with everything the Transactions detail shows: its refunds (newest first) with their credit notes, its GST
 * invoice, the subscription it was charged on, and the offer it came from. Null when it isn't this account's (or RLS
 * hides it).
 */
export async function getOrderDetail(tx: UserTx, subAccountId: string, orderId: string) {
  if (!UUID.test(orderId)) return null;
  const [order] = await tx.select().from(orders).where(and(eq(orders.subAccountId, subAccountId), eq(orders.id, orderId)));
  if (!order) return null;
  const [refundList, [invoice], [subscription], offers] = await Promise.all([
    tx.select().from(refunds).where(and(eq(refunds.subAccountId, subAccountId), eq(refunds.orderId, orderId))).orderBy(desc(refunds.createdAt)),
    tx.select({ id: invoices.id, number: invoices.number, total: invoices.total, currency: invoices.currency }).from(invoices).where(eq(invoices.orderId, orderId)),
    order.subscriptionId
      ? tx
          .select({ id: subscriptions.id, billing: subscriptions.billing, status: subscriptions.status, totalCount: subscriptions.totalCount, paidCount: subscriptions.paidCount })
          .from(subscriptions)
          .where(and(eq(subscriptions.subAccountId, subAccountId), eq(subscriptions.id, order.subscriptionId)))
      : Promise.resolve([]),
    // Upsells / downsells taken after this one, and the order this one came after.
    tx
      .select({ id: orders.id, productName: orders.productName, offerStep: orders.offerStep, status: orders.status, amount: orders.amount, currency: orders.currency })
      .from(orders)
      .where(and(eq(orders.subAccountId, subAccountId), order.parentOrderId ? eq(orders.id, order.parentOrderId) : eq(orders.parentOrderId, orderId))),
  ]);
  const notes = refundList.length
    ? await tx
        .select({ id: creditNotes.id, refundId: creditNotes.refundId, number: creditNotes.number, total: creditNotes.total, currency: creditNotes.currency, cancelledAt: creditNotes.cancelledAt })
        .from(creditNotes)
        .where(inArray(creditNotes.refundId, refundList.map((r) => r.id)))
    : [];
  const noteOf = new Map(notes.map((n) => [n.refundId, n]));
  return {
    order,
    refunds: refundList.map((r) => ({ ...r, creditNote: noteOf.get(r.id) ?? null })),
    invoice: invoice ?? null,
    subscription: subscription ?? null,
    parent: order.parentOrderId ? (offers[0] ?? null) : null,
    offers: order.parentOrderId ? [] : offers,
  };
}
export type OrderDetail = NonNullable<Awaited<ReturnType<typeof getOrderDetail>>>;
