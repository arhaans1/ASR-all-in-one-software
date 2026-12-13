import { runAppointmentReminders } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

/**
 * Sends one booking's due confirmation, "rescheduled" or "cancelled" email (and WhatsApp) now, instead of waiting for the
 * jobs tick: called with `after()` once the visitor books, moves or cancels. The tick still sends anything this misses;
 * each message is claimed once, so they never both send it. Never throws.
 */
export async function sendBookingMessagesNow(appointmentId: string) {
  const db = getDatabase();
  await runAppointmentReminders((fn) => withService(db, fn), {}, appointmentId).catch((error) =>
    console.error("booking message failed", error instanceof Error ? error.message : "error"),
  );
}
