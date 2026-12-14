import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Pop-up triggers": the page's pop-up form opens by itself after some seconds, once per visit, and
// not again for someone who sent it.
test("pages: the pop-up opens by itself after a delay, once per visit, never after sending", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "PopupAuto");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("radio", { name: "Start blank" }).click();
  await create.getByLabel("Page name").fill("Offer");
  await create.getByLabel("Web address").fill("offer-auto");
  await create.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const fields = [{ id: "email", kind: "email", label: "Your email", placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null }];
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields) values (${agencyId}, ${subAccountId}, 'Offer pop-up', ${db.json(fields)}) returning id`;
  await db`update pages set content = jsonb_set(jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Big offer", body: "Read on." }])}::jsonb), '{popup}', ${db.json({ formId: form!.id, heading: "Get the guide", subheading: null })}::jsonb) where id = ${pageId}`;
  await page.reload();

  // Set it up in the editor's Pop-ups dialog.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Pop-ups" }).click();
  const dialog = page.getByRole("dialog", { name: "Pop-ups" });
  await dialog.getByLabel("Opens by itself").selectOption("delay");
  await dialog.getByLabel("Seconds on the page").fill("1");
  await expect(dialog.getByLabel("How often")).toHaveValue("visit");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const [saved] = await db`select content -> 'popup' as popup from pages where id = ${pageId}`;
  expect(saved!.popup).toMatchObject({ autoOpen: "delay", autoDelay: 1 });
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();

  const visitor = await browser.newContext();
  const p = await visitor.newPage();
  await p.goto(`/p/${subAccountId}/offer-auto`);
  const popup = p.getByRole("dialog", { name: "Get the guide" });
  await expect(popup).toBeVisible({ timeout: 8000 });
  await p.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  // Same visit (tab): not again.
  await p.reload();
  await p.waitForTimeout(2500);
  await expect(popup).toBeHidden();
  // A new visit opens it; sending the form stops it for good.
  const p2 = await visitor.newPage();
  await p2.goto(`/p/${subAccountId}/offer-auto`);
  const popup2 = p2.getByRole("dialog", { name: "Get the guide" });
  await expect(popup2).toBeVisible({ timeout: 8000 });
  await popup2.getByLabel("Your email").fill("popup.reader@gmail.com");
  await popup2.getByRole("button", { name: "Submit" }).click();
  await expect(popup2.getByText(/thank/i).first()).toBeVisible();
  const p3 = await visitor.newPage();
  await p3.goto(`/p/${subAccountId}/offer-auto`);
  await p3.waitForTimeout(2500);
  await expect(p3.getByRole("dialog", { name: "Get the guide" })).toBeHidden();
  await visitor.close();

  // The Pop-ups panel shows the pop-up's last 30 days on this page (docs/FUNNELS.md "Pop-up numbers") and links to the form.
  await page.reload();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Pop-ups" }).click();
  const again = page.getByRole("dialog", { name: "Pop-ups" });
  await expect(again.locator("[data-popup-numbers]")).toHaveText(/Last 30 days: opened for \d+ (person|people) · 1 sent the form/);
  await expect(again.getByRole("link", { name: "Edit form" })).toHaveAttribute("href", `/s/${subAccountId}/forms/${form!.id}`);

  // Preview shows it over the page in the editor; sending is off.
  await again.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByRole("dialog", { name: "Get the guide" });
  await expect(preview.getByText("Preview · sending is off")).toBeVisible();
  await preview.getByLabel("Your email").fill("preview.only@gmail.com");
  await preview.getByRole("button", { name: "Submit" }).click();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(again).toBeVisible();
  const [sentCount] = await db`select count(*)::int as n from form_submissions where form_id = ${form!.id}`;
  expect(sentCount!.n).toBe(1);
});
