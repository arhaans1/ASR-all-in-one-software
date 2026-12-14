import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The contact page (docs/CONTACTS.md "Contact page"): header with the glance strip, quick actions that open the
// composer's tabs, About fields that save themselves with Undo, tags, field search and "Hide empty", right-column cards
// that stay folded, and on a phone the Activity / Details / Overview tabs with the bottom bar and no sideways scroll.
test("contact record: header, glance, quick actions, auto-save, tags, cards and the phone layout", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Record");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const [c] = await db<{ id: string }[]>`insert into contacts ${db({
    ...ids,
    first_name: "Meera",
    last_name: "Iyer",
    email: "meera.record@e2e.test",
    phone: "+919845011223",
    tags: ["vip"],
  })} returning id`;
  const [product] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Consult', 249900) returning id`;
  await db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Consult', ${c!.id}, 249900, 'INR', 'razorpay', ${`rec-${c!.id}`}, 'paid', now() - interval '3 days')`;
  await db`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, due_at) values (${agencyId}, ${subAccountId}, ${c!.id}, 'Send the brochure', now() - interval '2 days')`;

  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const header = page.getByTestId("contact-header");
  await expect(header.getByRole("heading", { name: "Meera Iyer" })).toBeVisible();

  // The glance strip: lifetime value and the overdue task.
  const glance = page.getByTestId("contact-glance");
  await expect(glance.locator('[data-glance="ltv"]')).toContainText("₹2,499");
  await expect(glance.locator('[data-glance="tasks"]')).toContainText("1 overdue");

  // Quick actions open the composer on the right tab.
  const actions = page.getByTestId("quick-actions");
  const composer = page.getByTestId("composer");
  await actions.getByRole("button", { name: "Call", exact: true }).click();
  await expect(composer.getByRole("tab", { name: "Log call" })).toHaveAttribute("aria-selected", "true");
  await actions.getByRole("button", { name: "Task", exact: true }).click();
  await expect(composer.getByRole("tab", { name: "Task" })).toHaveAttribute("aria-selected", "true");
  await actions.getByRole("button", { name: "Note", exact: true }).click();
  await expect(composer.getByRole("tab", { name: "Note" })).toHaveAttribute("aria-selected", "true");
  await expect(composer.getByLabel("New note")).toBeFocused();

  // About: a field saves itself, and Undo puts the old value back.
  const about = page.locator('[data-zone="about"]');
  const company = about.getByLabel("Company", { exact: true });
  await company.fill("Iyer Interiors");
  await company.press("Enter");
  await expect(page.getByText("Company saved.")).toBeVisible();
  await expect.poll(async () => (await db`select company_name from contacts where id = ${c!.id}`)[0]?.company_name).toBe("Iyer Interiors");
  await expect(about.getByTestId("autosave-state")).toContainText("Auto-saved");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Company put back.")).toBeVisible();
  await expect.poll(async () => (await db`select company_name from contacts where id = ${c!.id}`)[0]?.company_name ?? "").toBe("");
  await expect(company).toHaveValue("");

  // Field search and Hide empty.
  await about.getByLabel("Search fields").fill("phone");
  await expect(about.getByLabel("Phone", { exact: true })).toBeVisible();
  await expect(about.getByLabel("Email", { exact: true })).toBeHidden();
  await about.getByLabel("Search fields").fill("");
  await expect(about.getByLabel("Email", { exact: true })).toBeVisible();
  await about.getByRole("switch", { name: "Hide empty fields" }).check();
  await expect(company).toBeHidden();
  await expect(about.getByLabel("Email", { exact: true })).toBeVisible();
  await about.getByRole("switch", { name: "Hide empty fields" }).uncheck();
  await expect(company).toBeVisible();

  // Tags: add one, remove one.
  await header.getByRole("button", { name: "Tag", exact: true }).click();
  await header.getByLabel("New tag").fill("warm");
  await header.getByLabel("New tag").press("Enter");
  await expect(header.locator('[data-tag="warm"]')).toBeVisible();
  await header.getByRole("button", { name: "Remove tag vip" }).click();
  await expect(header.locator('[data-tag="vip"]')).toHaveCount(0);
  await expect.poll(async () => (await db<{ tags: string[] }[]>`select tags from contacts where id = ${c!.id}`)[0]?.tags).toEqual(["warm"]);

  // A right-column card folds, and stays folded after a reload.
  const tasksToggle = page.locator('[data-card="tasks"] h2 button');
  await expect(tasksToggle).toHaveAttribute("aria-expanded", "true");
  await tasksToggle.click();
  await expect(tasksToggle).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(page.locator('[data-card="tasks"] h2 button')).toHaveAttribute("aria-expanded", "false");

  // On a phone: three tabs, the bottom bar, and nothing wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const sections = page.getByRole("tablist", { name: "Contact sections" });
  await expect(sections).toBeVisible();
  const bar = page.getByTestId("contact-action-bar");
  await expect(bar).toBeVisible();
  await expect(page.locator('[data-zone="activity"]')).toBeVisible();
  await expect(page.locator('[data-zone="about"]')).toBeHidden();
  await sections.getByRole("tab", { name: "Details" }).click();
  await expect(page.locator('[data-zone="about"]')).toBeVisible();
  await expect(page.locator('[data-zone="activity"]')).toBeHidden();
  await expect(page).toHaveURL(/[?&]tab=details/);
  await sections.getByRole("tab", { name: "Overview" }).click();
  await expect(page.locator('[data-zone="linked"]')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // Every button on the bar is a comfortable size to tap.
  for (const box of await bar.locator("button, a").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(40);
  // More → Log a call goes back to Activity with the composer on Log call.
  await bar.getByRole("button", { name: "More" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Log a call" }).click();
  await expect(sections.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("composer").getByRole("tab", { name: "Log call" })).toHaveAttribute("aria-selected", "true");
  // The page's bottom isn't hidden under the bar.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const last = page.locator('[data-zone="activity"]');
  const [zoneBottom, barTop] = await Promise.all([last.evaluate((e) => e.getBoundingClientRect().bottom), bar.evaluate((e) => e.getBoundingClientRect().top)]);
  expect(zoneBottom).toBeLessThanOrEqual(barTop);
});
