/**
 * Which jobs each run of the every-minute tick does (docs/ARCHITECTURE.md "The tick's schedule").
 *
 * The tick used to ask the database for all of its ~60 kinds of work every minute, and nearly every answer was "nothing".
 * On a small database that alone took a good part of the CPU, all of it at the top of the minute. What someone waits
 * for (automations, messages, bookings, notifications, domains' certificates) still runs every minute and isn't listed here; the rest runs on
 * the minutes below, spread out so no minute gets them all.
 *
 * `every` and `at` are minutes of the UTC day: due when (minute of the day) % every === at. Each job finds its own due
 * work, so a minute the scheduler skipped only means that work waits for the job's next minute.
 */
type Slot = { every: 5 | 15 | 60; at: number };

export const TICK_SCHEDULE = {
  // Every 5 minutes: automations measured in days or tens of minutes, and emails nobody is waiting at the screen for.
  dateTriggers: { every: 5, at: 0 },
  staleDealTriggers: { every: 5, at: 1 },
  abandonedCheckoutTriggers: { every: 5, at: 2 },
  invoiceOverdueTriggers: { every: 5, at: 3 },
  memberInactiveTriggers: { every: 5, at: 4 },
  levelReachedTriggers: { every: 5, at: 1 },
  moduleUnlockEmails: { every: 5, at: 2 },
  groupCourseSchedule: { every: 5, at: 3 },
  documentEmails: { every: 5, at: 0 },
  invoiceEmails: { every: 5, at: 1 },
  paymentFailureEmails: { every: 5, at: 2 },
  supportEmails: { every: 5, at: 4 },
  bookingHolds: { every: 5, at: 3 },
  sendingDomains: { every: 5, at: 4 },
  waRegistrations: { every: 5, at: 1 },
  agencyOtpChecks: { every: 5, at: 2 },
  socialInsights: { every: 5, at: 4 },
  socialFeeds: { every: 5, at: 0 },
  metaInsights: { every: 5, at: 1 },
  gaSync: { every: 5, at: 2 },
  googleAdsInsights: { every: 5, at: 3 },
  imageCopies: { every: 5, at: 4 },
  storageTrash: { every: 5, at: 0 },
  warmConnections: { every: 5, at: 2 },
  // Every 15 minutes: day-based reminders, once-a-day syncs, and clean-up in batches.
  paypalCancelled: { every: 15, at: 9 },
  invoiceReminders: { every: 15, at: 6 },
  signReminders: { every: 15, at: 11 },
  recurringInvoices: { every: 15, at: 8 },
  claritySync: { every: 15, at: 13 },
  purgeArchived: { every: 15, at: 7 },
  purgeFiles: { every: 15, at: 9 },
  pageVisitsPrune: { every: 15, at: 3 },
  formVisitsPrune: { every: 15, at: 4 },
  popupVisitsPrune: { every: 15, at: 12 },
  metaLogPrune: { every: 15, at: 14 },
  // Every hour.
  purgeR2Files: { every: 60, at: 33 },
} as const satisfies Record<string, Slot>;

export type TickJob = keyof typeof TICK_SCHEDULE;

/** Whether a job runs in the tick that started at `now`. `all`: every job, whatever the minute (tests, or by hand). */
export function tickJobDue(job: TickJob, now: Date, all = false): boolean {
  const { every, at } = TICK_SCHEDULE[job];
  return all || (now.getUTCHours() * 60 + now.getUTCMinutes()) % every === at;
}
