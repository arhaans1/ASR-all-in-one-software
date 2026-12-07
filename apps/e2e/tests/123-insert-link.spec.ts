import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "Insert a link": booking pages, forms and the contact's own tracked trigger link in the composer.
test("inbox: insert a booking page and a tracked trigger link into a message", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Links");
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, email)
    values (${agencyId}, ${subAccountId}, 'Kavya', 'kavya@example.com') returning id`;
  const [cal] = await db`insert into calendars (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Consultation') returning id`;
  const [link] = await db`insert into trigger_links (agency_id, sub_account_id, name, slug, destination_url)
    values (${agencyId}, ${subAccountId}, 'Pricing page', 'pricing', 'https://smile.example.com/pricing') returning id`;

  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);
  await page.getByLabel("Send as").selectOption("note");

  const box = page.getByLabel("Message");
  await box.fill("Book here:");
  await page.getByLabel("Insert a link").selectOption({ label: "Consultation" });
  await expect(box).toHaveValue(new RegExp(`^Book here: https?://[^ ]+/book/${cal!.id}$`));

  await box.fill("Prices:");
  await page.getByLabel("Insert a link").selectOption({ label: "Pricing page" });
  await expect(box).toHaveValue(/^Prices: https?:\/\/[^ ]+\/l\/[^ ]+$/);
  const url = (await box.inputValue()).split(" ").pop()!;

  // The link is Kavya's own: opening it records her click and lands on the page.
  const res = await page.request.get(url, { maxRedirects: 0 });
  expect(res.status()).toBeGreaterThanOrEqual(300);
  expect(res.headers().location).toBe("https://smile.example.com/pricing");
  const clicks = await db`select contact_id from trigger_link_clicks where link_id = ${link!.id}`;
  expect(clicks.map((c) => c.contact_id)).toEqual([contact!.id]);
});
