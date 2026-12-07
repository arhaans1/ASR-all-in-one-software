import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/HIERARCHY.md "Pushing updates": refresh a template from its account, then push it to accounts made from it.
test("templates: refresh from the source account and push the update to accounts made from it", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Push");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  await db`insert into forms (agency_id, sub_account_id, name, fields) values (${agencyId}, ${subAccountId}, 'Book a call', ${db.json([{ key: "email", type: "email", label: "Email" }])})`;

  await page.goto(`/agency/${agencyId}/templates`);
  await page.getByRole("button", { name: "New template" }).first().click();
  const nt = page.getByRole("dialog");
  await nt.getByLabel("Name").fill("Push starter");
  await nt.getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();

  // A client account made from it.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const na = page.getByRole("dialog");
  await na.getByLabel("Business name").fill("Copy Clinic");
  await na.getByLabel("Start from a template").selectOption({ label: "Push starter" });
  await na.getByLabel("Start a project").selectOption({ label: "No project" });
  await na.getByRole("button", { name: "Create" }).click();
  await page.waitForURL((url) => /\/s\/[0-9a-f-]{36}/.test(url.pathname) && !url.pathname.includes(subAccountId));
  const copyAccount = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.goto(`/agency/${agencyId}/templates`);
  const card = page.locator("div.rounded-xl").filter({ hasText: "Push starter" }).last();
  await expect(card).toContainText("Version 1 · in 1 account");

  // The agency improves the form in the source account, then refreshes the template.
  await db`update forms set fields = ${db.json([{ key: "email", type: "email", label: "Email" }, { key: "phone", type: "phone", label: "Phone" }])}
    where sub_account_id = ${subAccountId} and name = 'Book a call'`;
  page.once("dialog", (d) => void d.accept());
  await card.getByRole("button", { name: /Refresh from/ }).click();
  await expect(page.getByText("Refreshed: version 2.")).toBeVisible();
  await expect(card).toContainText("Version 2");

  await card.getByRole("button", { name: "Push update" }).click();
  const push = page.getByRole("dialog");
  await expect(push.getByRole("checkbox", { name: /Copy Clinic · has version 1/ })).toBeChecked();
  await push.getByRole("button", { name: "Push to 1 account" }).click();
  await expect(push.locator('[data-push-result="Copy Clinic"]')).toContainText("1 updated");
  await push.getByRole("button", { name: "Done" }).click();

  const [form] = await db<{ fields: unknown[] }[]>`select fields from forms where sub_account_id = ${copyAccount} and name = 'Book a call'`;
  expect(form!.fields).toHaveLength(2);
});
