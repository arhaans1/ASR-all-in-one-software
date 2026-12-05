import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique } from "./helpers";

test("team: invite someone to a client account with Contacts only; they sign up, accept and see just that", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Team");
  const email = `${unique("staff")}@e2e.test`;

  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(email.toUpperCase());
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
  await expect(staff.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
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
