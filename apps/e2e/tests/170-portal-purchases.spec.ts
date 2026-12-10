import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// docs/PAYMENTS.md "Member portal purchases": the buyer's own paid orders on My account, never anyone else's.
test("member portal: My account lists the buyer's purchases", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Purchases");
  const email = `${unique("asha")}@gmail.com`;
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Asha', ${email}) returning id`;
  const [other] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Ravi', ${`${unique("ravi")}@gmail.com`}) returning id`;
  const [course] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Yoga basics', 'published') returning id`;
  await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${c!.id})`;

  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/account`);
  await expect(student.getByText("You haven't bought anything yet.")).toBeVisible();

  const order = (contact: string, name: string, amount: number, status: string, refunded = 0) =>
    db`insert into orders (id, agency_id, sub_account_id, contact_id, product_name, amount, currency, provider, provider_ref, status, refunded_amount, paid_at)
       values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${contact}, ${name}, ${amount}, 'INR', 'razorpay', ${unique("plink")}, ${status}, ${refunded}, ${status === "pending" ? null : new Date()})`;
  await order(c!.id, "Yoga basics", 199900, "paid", 50000);
  await order(c!.id, "Unpaid checkout", 99900, "pending");
  await order(other!.id, "Someone else's order", 49900, "paid");

  await student.reload();
  const list = student.getByTestId("portal-purchases");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("Yoga basics");
  await expect(list).toContainText("₹1,999.00");
  await expect(list).toContainText("₹500.00 refunded");
  await expect(list).not.toContainText("Unpaid checkout");
  await expect(list).not.toContainText("Someone else");
});
