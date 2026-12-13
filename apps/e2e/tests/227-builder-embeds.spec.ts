import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Pop-ups" and "Create in place", in the page builder (?builder=new): a form block's Create new form and
// Edit form link, and the Pop-ups panel's numbers and Preview (sending off) over the builder's canvas.
test("page builder: create a form in a form block, then preview its pop-up without sending", async ({ page }) => {
  const { subAccountId, agencyId } = await newWorkspace(page, "BuilderEmbeds");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("radio", { name: "Start blank" }).click();
  await create.getByLabel("Page name").fill("Embeds");
  await create.getByLabel("Web address").fill("builder-embeds");
  await create.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const fields = [{ id: "email", kind: "email", label: "Your email", placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null }];
  const [offer] = await db<{ id: string }[]>`insert into forms (agency_id, sub_account_id, name, fields) values (${agencyId}, ${subAccountId}, 'Offer pop-up', ${db.json(fields)}) returning id`;
  await db`update pages set content = jsonb_set(jsonb_set(content, '{sections}', ${db.json([
    { id: "f1", type: "form", heading: "Join the list", subheading: null, formId: null },
  ])}::jsonb), '{popup}', ${db.json({ formId: offer!.id, heading: "Get the guide", subheading: null })}::jsonb) where id = ${pageId}`;
  await db`insert into form_submissions (agency_id, sub_account_id, form_id, answers) values (${agencyId}, ${subAccountId}, ${offer!.id}, '[]')`;

  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // The form block: Create new form puts a new form in it; then Edit form links to it.
  await canvas.locator('[data-node-id="f1"]').click({ position: { x: 8, y: 8 } });
  const settings = page.getByRole("complementary", { name: "Settings" });
  await settings.getByRole("button", { name: "Create new form" }).click();
  const drawer = page.getByRole("dialog", { name: "Create a new form" });
  await drawer.getByLabel("Form name").fill("Block form");
  await drawer.getByRole("button", { name: "Save form" }).click();
  await expect(drawer).toBeHidden({ timeout: 20_000 });
  const made = await eventually(async () => (await db<{ id: string }[]>`select id from forms where sub_account_id = ${subAccountId} and name = 'Block form'`)[0], "the form");
  await eventually(async () => {
    const [row] = await db<{ content: { sections: { id: string; formId?: string | null }[] } }[]>`select content from pages where id = ${pageId}`;
    return row!.content.sections.find((s) => s.id === "f1")?.formId === made.id ? true : undefined;
  }, "the new form in the block");
  // The builder reloads the page after the change (and remounts, clearing the selection): wait until it has.
  await expect(page.locator("html[data-page-refreshing]")).toHaveCount(0);
  await canvas.locator('[data-node-id="f1"]').click({ position: { x: 8, y: 8 } });
  await expect(settings.getByRole("link", { name: "Edit form" })).toHaveAttribute("href", `/s/${subAccountId}/forms/${made.id}`);

  // Pop-ups: the main one shows its numbers; Preview opens it over the builder with sending off.
  await page.getByRole("button", { name: "Pop-ups" }).click();
  const card = page.locator("[data-popup-card]").first();
  await expect(card.locator("[data-popup-numbers]")).toHaveText(/Last 30 days: \d+ saw it · 1 sent/);
  // A page's only pop-up opens expanded.
  await card.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByRole("dialog", { name: "Get the guide" });
  await expect(preview.getByText("Preview · sending is off")).toBeVisible();
  await preview.getByLabel("Your email").fill("preview.only@gmail.com");
  await preview.getByRole("button", { name: "Submit" }).click();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  const [n] = await db<{ n: number }[]>`select count(*)::int as n from form_submissions where form_id = ${offer!.id}`;
  expect(n!.n).toBe(1);
});
