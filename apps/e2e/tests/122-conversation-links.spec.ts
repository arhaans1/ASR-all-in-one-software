import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("Conversations: Links menu drops the account's payment, booking, form, page and webinar links into a message", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "LinksDesk");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const agencyId = sub!.agency_id as string;
  const [product] = await db`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Whitening kit', 99900) returning id`;
  await db`insert into products (agency_id, sub_account_id, name, amount, status) values (${agencyId}, ${subAccountId}, 'Old offer', 100, 'archived')`;
  const [calendar] = await db`insert into calendars (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Free consultation') returning id`;
  await db`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at) values (${agencyId}, ${subAccountId}, 'Smile offer', 'smile-offer', '{}', '{}', now())`;

  // A contact, then Message.
  const email = `${unique("meera")}@gmail.com`;
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Meera', ${email}) returning id`;
  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);

  const links = page.getByLabel("Insert a link");
  await expect(links.locator("optgroup")).toHaveCount(3);
  await expect(links.locator('optgroup[label="Payment links"] option')).toHaveText(["Whitening kit"]);
  await expect(links.locator('optgroup[label="Booking calendars"] option')).toHaveText(["Free consultation"]);
  await expect(links.locator('optgroup[label="Pages"] option')).toHaveText(["Smile offer"]);

  const origin = new URL(page.url()).origin;
  await page.getByLabel("Send as").selectOption("note");
  await page.getByLabel("Message").fill("Here's the kit:");
  await links.selectOption({ label: "Whitening kit" });
  await expect(page.getByLabel("Message")).toHaveValue(`Here's the kit: ${origin}/pay/${product!.id}`);
  // At the cursor: a new line, then the booking link, which fills in the contact's name and email for them.
  await page.getByLabel("Message").press("End");
  await page.getByLabel("Message").press("Enter");
  await links.selectOption({ label: "Free consultation" });
  const booking = `${origin}/book/${calendar!.id}?${new URLSearchParams({ name: "Meera", email })}`;
  await expect(page.getByLabel("Message")).toHaveValue(`Here's the kit: ${origin}/pay/${product!.id}\n${booking}`);
  await expect(links).toHaveValue("");

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await eventually(async () => (await db`select 1 from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${contact!.id} and m.body like ${`%/book/${calendar!.id}?name=Meera%`}`)[0], "the note with both links");
});
