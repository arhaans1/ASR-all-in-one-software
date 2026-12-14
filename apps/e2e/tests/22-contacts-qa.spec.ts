import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("contacts: same phone in another format is flagged (Add anyway), search filters as you type, History shows notes", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Dupes");
  const add = async (first: string, phone: string) => {
    await page.goto(`/s/${subAccountId}/contacts`);
    await page.getByRole("button", { name: "Add contact" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("First name").fill(first);
    await dialog.getByLabel("Phone").fill(phone);
    await dialog.getByRole("button", { name: "Add contact" }).click();
    return dialog;
  };

  // Stored as E.164 whatever the format typed.
  await expect(await add("Ravi", "+91 98337 78712")).toBeHidden();
  const [ravi] = await db`select id, phone from contacts where sub_account_id = ${subAccountId} and first_name = 'Ravi'`;
  expect(ravi!.phone).toBe("+919833778712");

  // The same number typed another way: a warning naming Ravi, and nothing saved until "Add anyway".
  const dialog = await add("Ravi Senior", "+919833778712");
  await expect(dialog.getByRole("alert")).toContainText("Ravi already has this phone number");
  expect((await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId}`)[0]!.n).toBe(1);
  await dialog.getByLabel(/Add anyway/).check();
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  expect((await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId}`)[0]!.n).toBe(2);

  // Search filters as you type (no Enter).
  await add("Meena", "+91 99000 11111").then((d) => expect(d).toBeHidden());
  await page.goto(`/s/${subAccountId}/contacts`);
  const person = (name: string) => page.getByRole("table").getByRole("link", { name, exact: true });
  await expect(person("Meena")).toBeVisible();
  await page.getByLabel("Search contacts").pressSequentially("ravi", { delay: 40 });
  await expect(person("Meena")).toBeHidden();
  await expect(person("Ravi")).toBeVisible();
  await expect(page).toHaveURL(/[?&]q=ravi/);
  await expect(page.getByLabel("Search contacts")).toHaveValue("ravi");

  // A note shows in the contact's History.
  await page.goto(`/s/${subAccountId}/contacts/${ravi!.id}`);
  await page.getByPlaceholder(/note/i).first().fill("Wants a call after 6 pm");
  await page.getByRole("button", { name: /Add note|Save note/ }).first().click();
  await expect(page.getByText("Wants a call after 6 pm").first()).toBeVisible();
  await page.reload();
  // The change log is the timeline's "Changes" filter (admins).
  await page.getByRole("link", { name: /^Changes/ }).click();
  await expect(page.getByText(/added note/i).first()).toBeVisible();
});
