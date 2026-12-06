import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// 1 Nov 2025, 8:30 am in India, is still 31 Oct (8 pm) in Los Angeles: an account there sees 31 Oct.
const MOMENT = new Date("2025-11-01T03:00:00Z");
const fmt = (d: Date, timeZone: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...opts, timeZone }).format(d);

test("dates on the deals board, a course's students and the webinars list follow the account's (or the webinar's) time zone, not India's", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Zones");
  const tz = "America/Los_Angeles";
  await db`update sub_accounts set timezone = ${tz} where id = ${subAccountId}`;
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };

  const [contact] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Meera", last_name: "Rao" })} returning id`;
  const [pipeline] = await db<{ id: string }[]>`insert into pipelines ${db({ ...ids, name: "Clinic leads" })} returning id`;
  const [stage] = await db<{ id: string }[]>`insert into pipeline_stages ${db({ ...ids, pipeline_id: pipeline!.id, name: "New", position: 0 })} returning id`;
  await db`insert into opportunities ${db({ ...ids, pipeline_id: pipeline!.id, stage_id: stage!.id, contact_id: contact!.id, title: "Aligners for Meera", value: "45000", created_at: MOMENT, updated_at: MOMENT })}`;

  const short = { day: "numeric", month: "short", year: "numeric" } as const;
  expect(fmt(MOMENT, tz, short)).not.toBe(fmt(MOMENT, "Asia/Kolkata", short));
  await page.goto(`/s/${subAccountId}/opportunities?pipeline=${pipeline!.id}`);
  const card = page.getByText("Aligners for Meera").locator("xpath=ancestor::*[contains(@class,'rounded')][1]");
  await expect(card).toContainText(`Created ${fmt(MOMENT, tz, short)}`);
  await expect(card).toContainText(`Updated ${fmt(MOMENT, tz, { day: "numeric", month: "short" })}`);

  // A course's students: the day they joined, in the account's zone.
  const [course] = await db<{ id: string }[]>`insert into courses ${db({ ...ids, title: "Smile basics", status: "published" })} returning id`;
  await db`insert into course_enrollments ${db({ ...ids, course_id: course!.id, contact_id: contact!.id, enrolled_at: MOMENT })}`;
  await page.goto(`/s/${subAccountId}/courses/${course!.id}?tab=students`);
  const row = page.getByRole("row").filter({ hasText: "Meera" });
  await expect(row).toContainText(fmt(MOMENT, tz, { dateStyle: "medium" }));
  await expect(row).not.toContainText(fmt(MOMENT, "Asia/Kolkata", { dateStyle: "medium" }));

  // A live webinar's start: in the zone its times are set in (here New York, not the account's or India's).
  const startsAt = new Date("2026-12-20T03:00:00Z");
  await db`insert into webinars ${db({ ...ids, title: "Aligner Q&A night", kind: "live", timezone: "America/New_York", starts_at: startsAt })}`;
  await page.goto(`/s/${subAccountId}/webinars`);
  const webinar = page.getByRole("row").filter({ hasText: "Aligner Q&A night" });
  await expect(webinar).toContainText(fmt(startsAt, "America/New_York", { dateStyle: "medium", timeStyle: "short" }));
});
