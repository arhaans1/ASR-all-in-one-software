import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

/**
 * When a contact's first and latest tracked visits happened (docs/CONTACTS.md "Tracking details"): the earliest and the
 * newest of their form submissions, bookings, orders, subscriptions and webinar registrations that carried tracking.
 * Read as the person (RLS): records of modules they can't see don't count.
 */
export async function contactTouchDates(tx: UserTx, subAccountId: string, contactId: string): Promise<{ first: Date | null; latest: Date | null }> {
  const rows = await tx.execute<{ first: string | null; latest: string | null }>(sql`
    select min(at) as first, max(at) as latest from (
      select created_at as at from public.form_submissions where sub_account_id = ${subAccountId} and contact_id = ${contactId} and tracking <> '{}'::jsonb
      union all
      select created_at from public.appointments where sub_account_id = ${subAccountId} and contact_id = ${contactId} and tracking <> '{}'::jsonb
      union all
      select created_at from public.orders where sub_account_id = ${subAccountId} and contact_id = ${contactId} and tracking <> '{}'::jsonb
      union all
      select created_at from public.subscriptions where sub_account_id = ${subAccountId} and contact_id = ${contactId} and tracking <> '{}'::jsonb
      union all
      select registered_at from public.webinar_registrations where sub_account_id = ${subAccountId} and contact_id = ${contactId} and tracking <> '{}'::jsonb
    ) t`);
  const r = rows[0];
  return { first: r?.first ? new Date(r.first) : null, latest: r?.latest ? new Date(r.latest) : null };
}
