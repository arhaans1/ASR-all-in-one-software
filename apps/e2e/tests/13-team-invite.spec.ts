import { expect, test } from "@playwright/test";
import { db, newWorkspace, oldInvite, unique, uniquePhone } from "./helpers";

test("phone numbers when adding people: required with the email, a taken one isn't linked; older invitations keep theirs with a new link", async ({ page }) => {
  const { subAccountId, agencyId } = await newWorkspace(page, "Phones");
  const phone = uniquePhone();
  const email = `${unique("first")}@e2e.test`;
  const linked = async (e: string) => (await db`select lp.phone from login_phones lp join profiles p on p.id = lp.user_id where lower(p.email) = ${e}`)[0]?.phone ?? null;
  await page.goto(`/s/${subAccountId}/team`);
  const open = () => page.getByRole("button", { name: "Add user" }).first().click();
  await open();
  const dialog = page.getByRole("dialog");
  const add = dialog.getByRole("button", { name: "Add to team" });
  await dialog.getByLabel("Email").fill(email);
  await add.click();
  expect(await dialog.getByLabel("Phone number").evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
  await dialog.getByLabel("Phone number").fill(phone.slice(3)); // India is picked already
  await add.click();
  await expect(dialog).toBeHidden();
  expect(await linked(email)).toBe(phone);

  // The same number for someone else: they're added, the number stays with the first person, and it says so.
  const second = `${unique("second")}@e2e.test`;
  await open();
  await dialog.getByLabel("Email").fill(second);
  await dialog.getByLabel("Phone number").fill(phone);
  await add.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Their phone number wasn't linked: another account already signs in with it.")).toBeVisible();
  await expect(page.getByRole("main").getByRole("listitem").filter({ hasText: second })).toBeVisible();
  expect([await linked(email), await linked(second)]).toEqual([phone, null]);

  // An invitation from before, still pending: shown apart, and a new link keeps its phone.
  const waiting = `${unique("pending")}@e2e.test`;
  const waitingPhone = uniquePhone();
  await oldInvite(subAccountId, waiting, { phone: waitingPhone });
  await page.reload();
  const row = page.getByRole("listitem").filter({ hasText: waiting });
  await expect(row).toContainText(waitingPhone.slice(3, 8));
  const saved = async () => (await db`select phone, token_hash from invitations where email = ${waiting}`)[0]!;
  const before = await saved();
  await row.getByRole("button", { name: "Copy new link" }).click();
  await expect.poll(async () => (await saved()).token_hash).not.toBe(before.token_hash);
  expect((await saved()).phone).toBe(waitingPhone);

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
  await client.getByLabel("Owner's phone").fill(phone); // the first person's
  await client.getByLabel("Business name").fill("Owned Clinic");
  await client.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}\/team/);
  await expect(page.getByText("The owner's phone number wasn't linked")).toBeVisible();
  await expect(page.getByRole("main").getByRole("listitem").filter({ hasText: owner })).toBeVisible();
  expect(await linked(owner)).toBeNull();
});
