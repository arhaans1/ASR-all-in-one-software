import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

async function addContact(page: Page, subAccountId: string, c: { first: string; email?: string; phone?: string; tags: string }) {
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill(c.first);
  if (c.email) await dialog.getByLabel("Email").fill(c.email);
  if (c.phone) await dialog.getByLabel("Phone").fill(c.phone);
  await dialog.getByLabel("Tags").fill(c.tags);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
}

test("smart lists: filter by tags and phone, save as a list that keeps up with new contacts, edit its filters, rename and delete", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Lists");
  const person = (name: string) => page.getByRole("table").getByRole("link", { name, exact: true });
  await addContact(page, subAccountId, { first: "Ravi", phone: "98450 10001", tags: "vip, dental" });
  await addContact(page, subAccountId, { first: "Sita", email: `${unique("sita")}@gmail.com`, tags: "vip" });
  await addContact(page, subAccountId, { first: "Mohan", phone: "98450 10003", tags: "dental" });

  // Filters: has the "vip" tag and a phone → only Ravi.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: /^Filters/ }).click();
  let dialog = page.getByRole("dialog");
  const tagsAll = dialog.getByLabel("Has all of these tags");
  await tagsAll.fill("vip");
  await tagsAll.press("Enter");
  await dialog.getByLabel("Has phone").check();
  await dialog.getByRole("button", { name: "Show contacts" }).click();
  await expect(dialog).toBeHidden();
  await page.waitForURL(/[?&]f=/);
  await expect(person("Ravi")).toBeVisible();
  await expect(person("Sita")).toBeHidden();
  await expect(person("Mohan")).toBeHidden();

  // Save as a smart list.
  await page.getByRole("button", { name: "Save as smart list" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("List name").fill("VIP with phone");
  await dialog.getByRole("button", { name: "Save list" }).click();
  await expect(dialog).toBeHidden();
  const tabs = page.getByRole("tablist", { name: "Smart lists" });
  await expect(tabs.getByRole("tab", { name: /VIP with phone/ })).toContainText("1");
  const [list] = await db`select id from contact_smart_lists where sub_account_id = ${subAccountId} and name = 'VIP with phone'`;
  expect(list).toBeTruthy();

  // A new contact that matches shows up in the list without changing it.
  await addContact(page, subAccountId, { first: "Gopal", phone: "98450 10004", tags: "VIP" });
  await page.goto(`/s/${subAccountId}/contacts?list=${list!.id}`);
  await expect(person("Gopal")).toBeVisible();
  await expect(tabs.getByRole("tab", { name: /VIP with phone/ })).toContainText("2");

  // Edit the open list's filters (drop "Has phone"), then save them to the list.
  await page.getByRole("button", { name: /^Filters/ }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Has phone").uncheck();
  await dialog.getByRole("button", { name: "Show contacts" }).click();
  await expect(person("Sita")).toBeVisible();
  const tab = tabs.getByRole("tab", { name: /VIP with phone/ });
  await expect(tab).toContainText("edited");
  await tab.click();
  await page.getByRole("menuitem", { name: "Save filters to this list" }).click();
  await expect(tab).not.toContainText("edited");
  await expect(tab).toContainText("3");

  // Rename, then delete (the contacts stay).
  await tab.click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("List name").fill("All VIPs");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(tabs.getByRole("tab", { name: /All VIPs/ })).toBeVisible();
  await tabs.getByRole("tab", { name: /All VIPs/ }).click();
  await page.getByRole("menuitem", { name: "Delete list" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Delete/ }).click();
  await expect.poll(async () => (await db`select count(*)::int n from contact_smart_lists where sub_account_id = ${subAccountId}`)[0]!.n).toBe(0);
  expect((await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId}`)[0]!.n).toBe(4);
});
