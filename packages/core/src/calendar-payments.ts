import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { pushAppointment } from "./calendar-sync";
import { UserFacingError } from "./errors";
import type { CheckoutPopup } from "./payment-provider-base";
import { startCheckout } from "./payments";
import type { TrackingValues } from "./tracking";

/**
 * Paid bookings (docs/CALENDARS.md "Paid bookings"). A calendar can name a one-time product: the visitor's booking is
 * held ("pending_payment") while they pay on the provider's page, and the database confirms it when the order is paid
 * (`app.on_order_paid_booking`). Holds not paid within 30 minutes are released by the tick. All of these run with the
 * trusted service connection (`withService`).
 */

type Service = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** What a booking on the calendar costs (GST included), or null for a free calendar. */
export async function bookingPrice(service: UserTx, calendarId: string): Promise<{ productId: string; amount: number; currency: string } | null> {
  const [r] = await service.execute<{ product_id: string; amount: number; currency: string }>(sql`select * from app.calendar_booking_price(${calendarId})`);
  return r ? { productId: r.product_id, amount: r.amount, currency: r.currency } : null;
}

/**
 * Starts the checkout for a held booking and ties the order to it. If the provider can't be reached, the slot is freed
 * straight away and the visitor sees why.
 */
export async function startBookingPayment(
  service: Service,
  input: {
    appointmentId: string;
    productId: string;
    customer: { name: string; email: string; phone: string };
    origin: string;
    cancelUrl: string;
    tracking?: TrackingValues;
    /** The visitor's page can open the gateway's own window (docs/PAYMENTS.md "Checkout pop-ups"). */
    popup?: boolean;
  },
  f: typeof fetch = fetch,
): Promise<{ orderId: string; url: string; popup: CheckoutPopup | null }> {
  try {
    return await service(async (tx) => {
      const started = await startCheckout(tx, input.productId, { ...input.customer, cancelUrl: input.cancelUrl, tracking: input.tracking, popup: input.popup }, input.origin, f);
      const { orderId, url } = started;
      const [linked] = await tx.execute<{ ok: boolean }>(sql`select app.link_booking_order(${input.appointmentId}, ${orderId}) as ok`);
      if (!linked?.ok) throw new UserFacingError("That time isn't held for you any more. Please pick it again.");
      return { orderId, url, popup: "popup" in started ? started.popup : null };
    });
  } catch (error) {
    await service((tx) => tx.execute(sql`select app.cancel_booking_hold(${input.appointmentId})`)).catch((e) => console.error("booking hold not released", e));
    throw error;
  }
}

/** The same, for callers that can only follow a link: the gateway's payment page. */
export async function startBookingCheckout(service: Service, input: Omit<Parameters<typeof startBookingPayment>[1], "popup">, f: typeof fetch = fetch): Promise<string> {
  return (await startBookingPayment(service, input, f)).url;
}

/** The booking a paid order confirmed (null when the order isn't a paid booking). */
export async function orderBooking(service: UserTx, orderId: string): Promise<string | null> {
  const [r] = await service.execute<{ id: string | null }>(sql`select app.order_booking(${orderId}) as id`);
  return r?.id ?? null;
}

/** After a payment: a confirmed booking gets its Google / Outlook event and Meet or Zoom link. Never fails the payment. */
export async function syncPaidBooking(service: UserTx, orderId: string, f: typeof fetch = fetch): Promise<string | null> {
  const id = await orderBooking(service, orderId);
  if (id) await pushAppointment(service, id, f).catch((e) => console.error("paid booking not synced", e));
  return id;
}

/**
 * Paid bookings on a funnel page: keep the funnel's next step on the booking (the site they booked on only, checked by
 * the database against its origin), for /pay/return once paid.
 */
export async function setAppointmentAfterUrl(service: UserTx, appointmentId: string, url: string): Promise<void> {
  await service.execute(sql`select app.appointment_set_after_url(${appointmentId}::uuid, ${url})`);
}

/** Where a paid booking goes once paid, with its time and meeting name (null: none was kept). */
export async function appointmentAfter(service: UserTx, appointmentId: string): Promise<{ url: string; start: Date; end: Date; name: string } | null> {
  const [r] = await service.execute<{ after_url: string; starts_at: string | Date; ends_at: string | Date; calendar_name: string }>(sql`select * from app.appointment_after(${appointmentId}::uuid)`);
  return r ? { url: r.after_url, start: new Date(r.starts_at), end: new Date(r.ends_at), name: r.calendar_name } : null;
}

/** The tick: frees held slots not paid within 30 minutes. */
export async function runBookingHolds(run: Service): Promise<number> {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.release_booking_holds() as n`));
  return r?.n ?? 0;
}
