import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The contact page's header shows a city only when the contact gave one (docs/CONTACTS.md "Contact page"): never the
// account's time zone ("Kolkata"), an IP or browser guess, or the viewer's own location.
test("contact header: a city only when the contact gave it", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "HeaderCity");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  await db`update sub_accounts set timezone = 'Asia/Kolkata' where id = ${subAccountId}`;
  const [none] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "No", last_name: "City", custom_fields: { ip_address: "203.0.113.9", utm_source: "google" } })} returning id`;
  await page.goto(`/s/${subAccountId}/contacts/${none!.id}`);
  await expect(page.getByRole("heading", { name: "No City" })).toBeVisible();
  await expect(page.getByTestId("record-subline")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Kolkata");

  await db`insert into custom_field_definitions (agency_id, sub_account_id, object, key, label, type) values (${agencyId}, ${subAccountId}, 'contact', 'which_city_are_you_in', 'Which city are you in?', 'text')`;
  const [some] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Has", last_name: "City", custom_fields: { which_city_are_you_in: "Jaipur" } })} returning id`;
  await page.goto(`/s/${subAccountId}/contacts/${some!.id}`);
  await expect(page.getByTestId("record-subline")).toHaveText("Jaipur");
});
