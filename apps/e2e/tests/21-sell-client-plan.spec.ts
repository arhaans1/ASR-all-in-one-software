import { expect, test, type Page } from "@playwright/test";
import { createAgency, createLogin, db, sentTo, signUp, unique } from "./helpers";

/** An agency on Starter with a Growth client plan, sold one-time for ₹4,999 by its own workspace (live Razorpay keys). */
async function sellerWithGrowthPlan(page: Page) {
  const email = `${unique("seller")}@e2e.test`;
  await signUp(page, "Seller Owner", email);
  const agencyId = await createAgency(page, `Seller Agency ${unique("a")}`);
  // The platform owner puts the agency on Starter (5 accounts): Free's one place goes to its own workspace.
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;

  // A client plan.
  await page.goto(`/agency/${agencyId}/features`);
  await page.getByRole("button", { name: "New plan" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Growth");
  await dialog.getByLabel("Price (₹)").fill("4999");
  await dialog.getByLabel("Billed").selectOption("one_time");
  await dialog.getByRole("button", { name: "Create plan" }).click();
  await expect.poll(async () => (await db`select count(*)::int n from plans where agency_id = ${agencyId} and name = 'Growth'`)[0]!.n).toBe(1);
  const [plan] = await db`select id from plans where agency_id = ${agencyId} and name = 'Growth'`;

  // The agency's own workspace sells it.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Seller HQ");
  await dialog.getByLabel("Kind").selectOption("internal");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  const hq = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.goto(`/s/${hq}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  dialog = page.getByRole("dialog");
  // Live keys: test-mode orders never create accounts (docs/HIERARCHY.md). The mock stands in for Razorpay either way.
  await dialog.getByLabel("Key id").fill("rzp_live_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${hq}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Growth plan");
  await dialog.getByLabel("Price", { exact: true }).fill("4999");
  await dialog.getByLabel("Sells a client plan").selectOption(plan!.id);
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id, saas_plan_id from products where sub_account_id = ${hq} and name = 'Growth plan'`;
  expect(product!.saas_plan_id).toBe(plan!.id);
  return { agencyId, hq, planId: plan!.id as string, productId: product!.id as string };
}

test("selling a client plan: a buyer pays in the agency's own workspace, gets a client account on the plan and an owner invite, and signs in to it", async ({ page, browser }) => {
  const { agencyId, productId, planId } = await sellerWithGrowthPlan(page);
  const product = { id: productId };
  const plan = { id: planId };

  // The buyer pays.
  const buyerEmail = `${unique("dr-iyer")}@gmail.com`;
  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${product!.id}`);
  await buyer.getByLabel(/name/i).first().fill("Meera Iyer");
  await buyer.getByLabel(/email/i).first().fill(buyerEmail);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12377");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  // A client account on the Growth plan, and one owner invitation emailed to the buyer.
  const accountOf = async () => (await db`select id, name, kind, plan_id from sub_accounts where agency_id = ${agencyId} and kind = 'client'`).map((r) => ({ ...r }));
  await expect.poll(async () => (await accountOf()).length).toBe(1);
  const [account] = await accountOf();
  expect(account).toMatchObject({ kind: "client", plan_id: plan!.id });
  expect(account!.name).toMatch(/Meera/);
  const mails = (await sentTo("resend")).filter((r) => JSON.stringify(r.body).includes(buyerEmail));
  expect(mails).toHaveLength(1);
  const link = /https?:\/\/[^"\s<>]+\/invite\/[\w-]{20,}/.exec(JSON.stringify(mails[0]!.body))![0]!;

  // She signs up and owns the new account at once; the emailed link just opens it.
  const ctx = await browser.newContext();
  const owner = await ctx.newPage();
  await createLogin(owner, "Meera Iyer", buyerEmail);
  await owner.waitForURL(new RegExp(`/s/${account!.id}`));
  await owner.goto(new URL(link).pathname);
  await owner.waitForURL(new RegExp(`/s/${account!.id}`));
  const [member] = await db`select m.role from sub_account_members m join profiles p on p.id = m.user_id where m.sub_account_id = ${account!.id} and lower(p.email) = ${buyerEmail.toLowerCase()}`;
  expect(member).toBeTruthy();
  await ctx.close();
});

test("paying a client plan for an existing client account: the signed payment link moves that account to the plan, with no new account and no invite", async ({ page, browser }) => {
  const { agencyId, planId, productId } = await sellerWithGrowthPlan(page);
  // A client account the agency made by hand, with no plan.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Acme Dental");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  const acme = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Client accounts → Acme's "…" menu → Payment link → Growth.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "Actions for Acme Dental" }).click();
  await page.getByRole("menuitem", { name: "Payment link" }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Acme Dental has no plan yet.")).toBeVisible();
  await dialog.getByRole("button", { name: "Get link" }).click();
  const link = await dialog.getByLabel("Payment link for Growth plan").inputValue();
  expect(link).toMatch(new RegExp(`/pay/${productId}\\?for=`));

  const clientsBefore = (await db`select count(*)::int n from sub_accounts where agency_id = ${agencyId} and kind = 'client'`)[0]!.n;
  const buyerEmail = `${unique("acme-owner")}@gmail.com`;

  // A tampered link is refused on the page.
  const buyer = await browser.newPage();
  const url = new URL(link);
  const token = url.searchParams.get("for")!;
  await buyer.goto(`${url.pathname}?for=${encodeURIComponent(token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA"))}`);
  await expect(buyer.getByText(/payment link isn't valid/i)).toBeVisible();

  // The real link says which account it's for, and paying it changes that account's plan.
  await buyer.goto(`${url.pathname}${url.search}`);
  await expect(buyer.getByText("Plan for Acme Dental")).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Ravi Acme");
  await buyer.getByLabel(/email/i).first().fill(buyerEmail);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12399");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  await expect.poll(async () => (await db`select plan_id from sub_accounts where id = ${acme}`)[0]!.plan_id).toBe(planId);
  expect((await db`select count(*)::int n from sub_accounts where agency_id = ${agencyId} and kind = 'client'`)[0]!.n).toBe(clientsBefore);
  const [onboarding] = await db`select status, sub_account_id, invitation_id from client_onboardings where agency_id = ${agencyId} and sub_account_id = ${acme} and source = 'checkout'`;
  expect(onboarding).toMatchObject({ status: "attached", sub_account_id: acme, invitation_id: null });
  expect((await sentTo("resend")).filter((r) => JSON.stringify(r.body).includes(buyerEmail))).toHaveLength(0);

  // The agency sees the account on the plan.
  await page.reload();
  await page.getByRole("button", { name: "Actions for Acme Dental" }).click();
  await page.getByRole("menuitem", { name: "Payment link" }).click();
  await expect(page.getByRole("dialog").getByText(/Acme Dental is on/)).toContainText("Growth");
});
