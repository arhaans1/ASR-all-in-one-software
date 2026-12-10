import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/PAYMENTS.md "When a recurring payment fails": a failed renewal pauses the course the product gave, and the
// contact page and Payments → Subscriptions show it. Seeded with SQL; the webhook step is the same database function.
test("failed recurring payment: access paused, shown on the contact and in Payments; paid again restores it", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Dunning");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const [contact] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Ravi", last_name: "Kumar", email: "ravi.dunning@e2e.test" })} returning id`;
  const [course] = await db<{ id: string }[]>`insert into courses ${db({ ...ids, title: "Strength Club", status: "published" })} returning id`;
  const [product] = await db<{ id: string }[]>`
    insert into products (agency_id, sub_account_id, name, amount, billing, billing_interval, billing_interval_count, course_id)
    values (${agencyId}, ${subAccountId}, 'Club membership', 99900, 'subscription', 'month', 1, ${course!.id}) returning id`;
  const providerSub = `sub_e2e${Date.now()}`;
  const [sub] = await db<{ id: string }[]>`
    insert into subscriptions (id, agency_id, sub_account_id, product_id, product_name, contact_id, provider, provider_ref, provider_subscription_id,
      billing, status, amount, currency, interval, interval_count, paid_count, started_at, customer)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Club membership', ${contact!.id}, 'razorpay', ${providerSub}, ${providerSub},
      'subscription', 'active', 99900, 'INR', 'month', 1, 1, now(), ${db.json({ name: "Ravi Kumar", email: "ravi.dunning@e2e.test" })}) returning id`;
  await db`insert into course_enrollments ${db({ ...ids, course_id: course!.id, contact_id: contact!.id, source: "payment", status: "active" })}`;

  // The renewal fails (what the verified Razorpay webhook calls).
  await db`select app.subscription_payment_failed(${subAccountId}, 'razorpay', ${providerSub}, null, ${`pending:${providerSub}:1`}, null, null, 'https://rzp.io/i/e2e')`;
  const [enrollment] = await db`select status, paused_subscription_id from course_enrollments where contact_id = ${contact!.id}`;
  expect(enrollment).toMatchObject({ status: "revoked", paused_subscription_id: sub!.id });

  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  const payments = page.getByRole("list", { name: "Orders and subscriptions" });
  const subRow = payments.getByRole("listitem").filter({ hasText: "Subscription" }).filter({ hasText: "Club membership" });
  await expect(subRow.getByText("Payment failed")).toBeVisible();
  await expect(subRow.getByText("Access paused")).toBeVisible();
  const failure = payments.getByTestId("payment-failure");
  await expect(failure.getByText("Failed payment · Club membership")).toBeVisible();
  await expect(failure.getByText("Unpaid")).toBeVisible();
  await expect(failure.getByText(/999/)).toBeVisible();
  const access = page.getByRole("list", { name: "Course and community access" });
  await expect(access.getByRole("listitem").filter({ hasText: "Strength Club" }).getByText("Removed", { exact: true }).first()).toBeVisible();

  await page.goto(`/s/${subAccountId}/payments`);
  await expect(page.getByRole("row").filter({ hasText: "Club membership" }).getByText("Access paused")).toBeVisible();

  // Paid at the next retry: access back, the failure shows as paid later.
  await db`select * from app.subscription_charged(${subAccountId}, 'razorpay', ${providerSub}, null, 'pay_e2e2', 'pay_e2e2', 99900, null)`;
  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  await expect(failure.getByText("Paid later")).toBeVisible();
  await expect(subRow.getByText("Access paused")).toHaveCount(0);
  await expect(subRow.getByText("Active")).toBeVisible();
  const [after] = await db`select status, paused_subscription_id from course_enrollments where contact_id = ${contact!.id}`;
  expect(after).toMatchObject({ status: "active", paused_subscription_id: null });
});
