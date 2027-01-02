import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";
import { layoutProblems } from "./layout-problems";

// docs/PUSH.md "Sales and payments", "Deals and tasks": a sale opens its order, a won deal its deal, a task its contact.
test("sale, won deal and task alerts open what they're about", async ({ page }) => {
  const { email, agencyId, subAccountId: sub } = await newWorkspace(page, "Sale");
  const [me] = await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
  await db`insert into sub_account_members (sub_account_id, agency_id, user_id, role) values (${sub}, ${agencyId}, ${me!.id}, 'admin') on conflict do nothing`;
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, phone) values (${agencyId}, ${sub}, 'Asha', 'Rao', '+919800005432') returning id`;
  const [order] = await db<{ id: string }[]>`insert into orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, customer)
    values (gen_random_uuid(), ${agencyId}, ${sub}, 'Sleep Better Course', ${contact!.id}, 199900, 'INR', 'razorpay', ${`e2e_${sub}`}, 'pending', ${db.json({ name: "Asha Rao", email: "asha@e2e.test" })}) returning id`;
  await db`update orders set status = 'paid', paid_at = now() where id = ${order!.id}`;
  const [pipeline] = await db<{ id: string }[]>`insert into pipelines (agency_id, sub_account_id, name) values (${agencyId}, ${sub}, 'E2E pipeline') returning id`;
  const [stage] = await db<{ id: string }[]>`insert into pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position) values (${agencyId}, ${sub}, ${pipeline!.id}, 'New', 0) returning id`;
  const [deal] = await db<{ id: string }[]>`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency, owner_user_id)
    values (${agencyId}, ${sub}, ${pipeline!.id}, ${stage!.id}, ${contact!.id}, 'Braces plan', 50000, 'INR', ${me!.id}) returning id`;
  await db`update opportunities set status = 'won' where id = ${deal!.id}`;
  await db`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, body, assigned_user_id) values (${agencyId}, ${sub}, ${contact!.id}, 'Send welcome kit', '', ${me!.id})`;

  await page.setViewportSize({ width: 390, height: 844 });
  const updates = page.getByRole("list", { name: "Updates" });
  const open = async (name: RegExp) => {
    await page.goto(`/s/${sub}/contacts`);
    const many = page.getByText(/^\d+ new updates$/);
    await expect(many.or(updates)).toBeVisible();
    if (await many.isVisible()) await many.click();
    expect(await layoutProblems(page)).toEqual([]);
    await updates.getByRole("link", { name }).click();
  };
  await open(/New sale: ₹1,999/);
  await expect(page).toHaveURL(new RegExp(`/payments/transactions/${order!.id}`));
  await expect(page.getByText("Sleep Better Course").first()).toBeVisible();

  await open(/Deal won: Braces plan/);
  await expect(page).toHaveURL(new RegExp(`/opportunities\\?deal=${deal!.id}`));
  await expect(page.getByRole("dialog").getByText("Braces plan").first()).toBeVisible();

  await open(/New task: Send welcome kit/);
  await expect(page).toHaveURL(new RegExp(`/contacts/${contact!.id}\\?tab=overview&task=`));
  await expect(page.getByText("Send welcome kit").filter({ visible: true }).first()).toBeVisible();

  // The sale sound is the person's own switch.
  await page.goto("/account/notifications");
  const sound = page.getByRole("checkbox", { name: "New sale: sound" });
  await expect(sound).toBeChecked();
  await sound.uncheck();
  await page.getByRole("button", { name: "Save notifications" }).click();
  await expect(page.getByText("Notification settings saved.")).toBeVisible();
  await page.reload();
  await expect(sound).not.toBeChecked();
  expect([...(await db`select push, email, in_app, sound from notification_preferences where user_id = ${me!.id} and type = 'sale'`)]).toEqual([{ push: null, email: null, in_app: null, sound: false }]);
});
