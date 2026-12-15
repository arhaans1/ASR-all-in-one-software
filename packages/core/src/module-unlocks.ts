import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { deliverMessage } from "./conversations";
import type { TransportFactory } from "./messaging-providers";
import { memberPortalUrl, portalOf } from "./portal-address";

// Drip unlock notices (docs/COURSES.md "When a module opens"): when a module opens for a member by drip, the bell
// shows it (app.student_notifications, kind 'unlock') and the jobs tick emails the member once from the client's own
// email. Members turn the email off in My account; the team turns it off per course ("Email members when a module
// opens"). Push notifications are for team members only, so members get the bell and the email.

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

export type DueUnlock = {
  enrollment_id: string;
  module_id: string;
  sub_account_id: string;
  contact_id: string;
  email: string;
  first_name: string | null;
  course_id: string;
  course_title: string;
  module_title: string;
  lessons: number;
  business_name: string;
};

/** The "A new module is open" email; `link` is the course in the member portal, when the portal has an address. */
export function moduleUnlockEmail(u: DueUnlock, link: string | null) {
  const subject = `New in ${u.course_title}: ${u.module_title}`.slice(0, 200);
  const body = [
    `Hi ${u.first_name?.trim() || "there"},`,
    `A new module of ${u.course_title} is open for you: ${u.module_title} (${u.lessons} ${u.lessons === 1 ? "lesson" : "lessons"}).`,
    link ? `Start it here: ${link}` : null,
    u.business_name,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, body };
}

/** Emails members whose module opened by drip in the last 2 days; each member hears about each module once. */
export async function runModuleUnlockEmails(run: Runner, deps: { transport?: TransportFactory } = {}) {
  const due = await run((tx) => tx.execute<DueUnlock>(sql`select * from app.module_unlocks_due(200)`));
  let sent = 0;
  for (const u of due) {
    await run(async (tx) => {
      const portal = await memberPortalUrl(tx, (await portalOf(tx, { courseId: u.course_id })) ?? u.sub_account_id, process.env.APP_URL ?? "");
      const { subject, body } = moduleUnlockEmail(u, /^https?:\/\//.test(portal) ? `${portal}/c/${u.course_id}` : null);
      const [mark] = await tx.execute<{ ok: boolean }>(sql`select app.module_unlock_mark(${u.enrollment_id}, ${u.module_id}) as ok`);
      if (!mark?.ok) return;
      const [m] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${u.sub_account_id}, ${u.contact_id}, ${subject}, ${body}) as id`);
      if (m?.id) {
        await deliverMessage(tx, { messageId: m.id, subAccountId: u.sub_account_id, channel: "email", to: u.email, subject, body, portal: true }, deps);
        sent += 1;
      }
    });
  }
  return { due: due.length, sent };
}

/** The member's "A new module of my course opens" email setting. Portal only (withService). */
export async function studentSaveNotifyUnlocks(tx: UserTx, sub: string, contactId: string, on: boolean) {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.student_save_notify_unlocks(${sub}, ${contactId}, ${on}) as ok`);
  return Boolean(row?.ok);
}
