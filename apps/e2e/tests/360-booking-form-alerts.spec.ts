import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";
import { layoutProblems } from "./layout-problems";

// docs/PUSH.md "Appointments and forms": a booking and a form submission show as quiet updates, and tapping one opens
// the contact with the booking and everything they answered.
test("booking and form alerts open the contact with the booking and the answers", async ({ page }) => {
  const { email, agencyId, subAccountId: sub } = await newWorkspace(page, "Bkal");
  const [me] = await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
  await db`insert into sub_account_members (sub_account_id, agency_id, user_id, role) values (${sub}, ${agencyId}, ${me!.id}, 'admin') on conflict do nothing`;
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, phone, owner_user_id) values (${agencyId}, ${sub}, 'Asha', 'Rao', '+919800004321', ${me!.id}) returning id`;
  const [form] = await db<{ id: string }[]>`insert into forms (agency_id, sub_account_id, name, status) values (${agencyId}, ${sub}, 'Free check-up', 'active') returning id`;
  const [cal] = await db<{ id: string }[]>`insert into calendars (agency_id, sub_account_id, name, owner_user_id) values (${agencyId}, ${sub}, 'Discovery call', ${me!.id}) returning id`;
  await db`insert into form_submissions (agency_id, sub_account_id, form_id, contact_id, answers, meta) values (${agencyId}, ${sub}, ${form!.id}, ${contact!.id}, ${db.json([{ id: "q1", label: "Your main goal", value: "Sleep better" }])}, '{}'::jsonb)`;
  await db`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, source, answers)
    values (${agencyId}, ${sub}, ${cal!.id}, ${contact!.id}, now() + interval '2 days', now() + interval '2 days 30 minutes', 'booked', 'booking page', ${db.json([{ id: "b1", label: "Anything to share?", value: "First visit" }])})`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/s/${sub}/contacts`);
  await page.getByText("2 new updates").click();
  const updates = page.getByRole("list", { name: "Updates" });
  await expect(updates.getByRole("link")).toHaveCount(2);
  expect(await layoutProblems(page)).toEqual([]);

  await updates.getByRole("link", { name: /New appointment: Asha Rao/ }).click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${contact!.id}\\?appointment=`));
  const card = page.getByTestId("from-alert");
  await expect(card.getByRole("heading", { name: "Appointment" })).toBeVisible();
  await expect(card.getByText("Discovery call")).toBeVisible();
  await expect(card.getByText("First visit")).toBeVisible();
  await expect(card.getByText("Sleep better")).toBeVisible();
  expect(await layoutProblems(page)).toEqual([]);

  // It's read now; the form's own alert is still there, on its own.
  await updates.getByRole("link", { name: /New form submission: Asha Rao/ }).click();
  await expect(page).toHaveURL(/\?submission=/);
  await expect(card.getByRole("heading", { name: "Form submission" })).toBeVisible();
  await expect(card.getByText("Sleep better")).toBeVisible();
  await expect(updates).toBeHidden();
  await card.getByRole("link", { name: "Close" }).click();
  await expect(card).toBeHidden();
  await expect.poll(async () => (await db`select 1 from team_notifications where user_id = ${me!.id} and sub_account_id = ${sub} and read_at is null`).length).toBe(0);
});
