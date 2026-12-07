import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("Conversations: Links menu puts in the contact's own tracked copy of a trigger link", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Tracked");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const agencyId = sub!.agency_id as string;
  const [link] = await db`insert into trigger_links (agency_id, sub_account_id, name, slug, destination_url) values (${agencyId}, ${subAccountId}, 'Price list', 'price-list', 'https://example.com/prices') returning id`;
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Ravi', ${`${unique("ravi")}@gmail.com`}) returning id`;

  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);

  const links = page.getByLabel("Insert a link");
  await expect(links.locator('optgroup[label="Trigger links (tracked)"] option')).toHaveText(["Price list"]);
  await links.selectOption({ label: "Price list" });
  const origin = new URL(page.url()).origin;
  const value = await page.getByLabel("Message").inputValue();
  // /l/<link>.<contact>.<signature>: the click is recorded on this contact.
  expect(value).toMatch(new RegExp(`^${origin}/l/${link!.id}\\.${contact!.id}\\.[\\w-]+$`));

  // Opening it goes on to the destination.
  const res = await page.request.get(value, { maxRedirects: 0 });
  expect(res.status()).toBeGreaterThanOrEqual(300);
  expect(res.headers().location).toContain("https://example.com/prices");
});
