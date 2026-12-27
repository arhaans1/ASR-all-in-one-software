import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("team: invite someone to a client account with Contacts only; they sign up, accept and see just that", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Team");
  const email = `${unique("staff")}@e2e.test`;

  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(email.toUpperCase());
  await dialog.getByLabel("Phone number").fill(uniquePhone());
  // Only Contacts.
  for (const box of await dialog.locator('input[name="modules"]').all()) await box.uncheck();
  await dialog.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await dialog.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => {
    const values = await dialog.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    return values.concat(await dialog.locator("code, a").allTextContents()).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  };
  await expect.poll(linkIn).not.toBeNull();
  const link = (await linkIn())!;
  const path = new URL(/https?:\/\/\S+\/invite\/[\w-]+/.exec(link)![0]).pathname;
  const [inv] = await db`select email, accepted_at, modules from invitations where sub_account_id = ${subAccountId} order by created_at desc limit 1`;
  // Saved in lower case, whatever was typed.
  expect(inv).toMatchObject({ email, accepted_at: null, modules: ["contacts"] });

  // The invited person signs up (another browser) and opens their link.
  const ctx = await browser.newContext();
  const staff = await ctx.newPage();
  await signUp(staff, "Neha Staff", email);
  await staff.goto(path);
  await staff.getByRole("button", { name: "Accept invitation" }).click();
  await staff.waitForURL(new RegExp(`/s/${subAccountId}`));
  expect((await db`select accepted_at from invitations where sub_account_id = ${subAccountId} and email = ${email}`)[0]!.accepted_at).not.toBeNull();

  // Their menu has Contacts, not Payments; Payments itself is refused.
  const nav = staff.getByRole("navigation").first();
  await expect(nav.getByRole("link", { name: "Contacts" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Payments" })).toHaveCount(0);
  await staff.goto(`/s/${subAccountId}/payments`);
  await expect(staff.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await staff.goto(`/s/${subAccountId}/contacts`);
  await expect(staff.getByRole("heading", { name: "Contacts" })).toBeVisible();

  // The link can't be used again.
  await staff.goto(path);
  await expect(staff.getByText("This invitation has already been used.")).toBeVisible();

  // The owner sees them in the team list.
  await page.goto(`/s/${subAccountId}/team`);
  await expect(page.getByText("Neha Staff").first()).toBeVisible();
  await ctx.close();
});

test("phone numbers on invitations: required with the email, one person each, shown while pending and kept by a new link", async ({ page }) => {
  const { subAccountId, agencyId } = await newWorkspace(page, "Phones");
  const phone = uniquePhone();
  const email = `${unique("pending")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const dialog = page.getByRole("dialog");
  const create = dialog.getByRole("button", { name: "Create invite link" });
  await dialog.getByLabel("Email").fill(email);
  await create.click();
  expect(await dialog.getByLabel("Phone number").evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
  await dialog.getByLabel("Phone number").fill(phone.slice(3)); // India is picked already
  await create.click();
  await expect(dialog.getByLabel("Link to copy")).toHaveValue(/\/invite\//);
  // The form is empty again for the next person; the same number for someone else is refused.
  await expect(dialog.getByLabel("Phone number")).toHaveValue("");
  await dialog.getByLabel("Email").fill(`${unique("other")}@e2e.test`);
  await dialog.getByLabel("Phone number").fill(phone);
  await create.click();
  await expect(dialog.getByText("This phone number is already on another pending invitation.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.reload();
  const row = page.getByRole("listitem").filter({ hasText: email });
  await expect(row).toContainText(phone.slice(3, 8));
  const saved = async () => (await db`select phone, token_hash from invitations where email = ${email}`)[0]!;
  const before = await saved();
  expect(before.phone).toBe(phone);
  await row.getByRole("button", { name: "Copy new link" }).click();
  await expect.poll(async () => (await saved()).token_hash).not.toBe(before.token_hash);
  expect((await saved()).phone).toBe(phone);

  // A new client account's owner (on a plan with room for one more): the email makes the phone required, and the phone the email.
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const client = page.getByRole("dialog");
  const missing = (label: string) => client.getByLabel(label).evaluate((el) => (el as HTMLInputElement).required);
  expect([await missing("Owner's email"), await missing("Owner's phone")]).toEqual([false, false]);
  await client.getByLabel("Owner's phone").fill("98765");
  await expect.poll(() => missing("Owner's email")).toBe(true);
  await client.getByLabel("Owner's phone").fill("");
  const owner = `${unique("owner")}@e2e.test`;
  await client.getByLabel("Owner's email").fill(owner);
  await expect.poll(() => missing("Owner's phone")).toBe(true);
  const ownerPhone = uniquePhone();
  await client.getByLabel("Owner's phone").fill(ownerPhone);
  await client.getByLabel("Business name").fill("Owned Clinic");
  await client.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}\/team/);
  expect((await db`select phone from invitations where email = ${owner}`)[0]!.phone).toBe(ownerPhone);
});
