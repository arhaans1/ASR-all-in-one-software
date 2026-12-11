import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

type Design = { blocks: { type: string; url?: string; label?: string; text?: string }[] };

test("email templates: customise a starter design, start a broadcast from it (a copy), save a broadcast's design as a template, and delete one", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Mailers");
  const base = `/s/${subAccountId}/broadcasts/templates`;

  // Nothing saved yet: the starter designs are offered.
  await page.goto(base);
  await expect(page.getByText("No saved templates yet")).toBeVisible();
  const offer = page.locator("div.rounded-xl, div.rounded-2xl").filter({ has: page.getByText("Offer", { exact: true }) }).last();
  await offer.getByRole("link", { name: "Customise" }).click();
  await page.waitForURL(/templates\/new\?starter=offer/);
  await expect(page.getByLabel(/^Name/)).toHaveValue("Offer");
  await expect(page.getByLabel(/^Subject/)).toHaveValue("{{contact.first_name | Friend}}, a special offer for you");

  // The starter's button has no link yet: the designer says so, and the preview leaves it out until it has one.
  await page.getByLabel(/^Name/).fill("Diwali offer");
  await page.getByRole("button", { name: /^button\s*Claim the offer/ }).click();
  const warning = page.getByText("Add the button's link. Until it has one, the button isn't in the email.");
  await expect(warning).toBeVisible();
  const preview = page.frameLocator("iframe").first();
  await expect(preview.getByRole("link", { name: "Claim the offer" })).toHaveCount(0);
  await page.getByLabel("Button link").fill("https://smile.example.com/diwali");
  await expect(warning).toHaveCount(0);
  await expect(preview.getByRole("link", { name: "Claim the offer" })).toHaveAttribute("href", "https://smile.example.com/diwali");

  // Each block's buttons say which block they act on: remove the divider (block 4).
  await page.getByRole("button", { name: "Remove block 4 (divider)" }).click();
  await expect(page.getByRole("button", { name: "Move block 1 (heading) up" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Move block 4 (text) down" })).toBeDisabled();
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  await page.waitForURL(/templates\/[0-9a-f-]{36}$/);
  const templateId = /templates\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.goto(base);
  const row = page.getByRole("row").filter({ hasText: "Diwali offer" });
  await expect(row).toContainText("a special offer for you");
  await expect(row.getByRole("cell").nth(2)).toHaveText("4");

  // A broadcast starts from it: the design and subject are copied in.
  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Festive mailer");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const broadcastId = /broadcasts\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Designed" }).click();
  await expect(page.getByRole("button", { name: "Designed" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Plain text" })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Start from a template" }).click();
  const picker = page.getByRole("listbox", { name: "Email templates" });
  await picker.getByRole("option", { name: "Diwali offer" }).click();
  await expect(picker.getByRole("option", { name: /Welcome\s*\(starter\)/ })).toBeVisible(); // starters are offered too
  await expect(page.frameLocator('iframe[title="Preview of Diwali offer"]').getByText("20% off, this week only")).toBeVisible();
  await page.getByRole("button", { name: "Use this template" }).click();
  await expect(page.getByText('Started from "Diwali offer".')).toBeVisible();
  await expect(page.getByLabel("Subject")).toHaveValue("{{contact.first_name | Friend}}, a special offer for you");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const copied = async () => (await db<{ subject: string; design: Design }[]>`select subject, design from broadcasts where id = ${broadcastId}`)[0]!;
  expect((await copied()).design.blocks.find((b) => b.type === "button")).toMatchObject({ label: "Claim the offer", url: "https://smile.example.com/diwali" });

  // Changing the template later doesn't change the broadcast.
  await page.goto(`${base}/${templateId}`);
  await page.getByLabel(/^Subject/).fill("Last call: Diwali offer");
  await page.getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  await expect.poll(async () => (await db`select subject from email_templates where id = ${templateId}`)[0]!.subject).toBe("Last call: Diwali offer");
  expect((await copied()).subject).toBe("{{contact.first_name | Friend}}, a special offer for you");

  // A broadcast's design saved as a new template.
  await page.goto(`/s/${subAccountId}/broadcasts/${broadcastId}`);
  await page.getByRole("button", { name: "Save as template" }).click();
  await page.getByLabel("Template name").fill("Festive copy");
  await page.getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText('Saved "Festive copy" to your email templates.')).toBeVisible();

  // Deleting a template asks first; the broadcast made from it stays as it is.
  await page.goto(`${base}/${templateId}`);
  await page.getByRole("button", { name: "Delete template" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete template" }).click();
  await expect(page.getByText("Template deleted.")).toBeVisible();
  await page.waitForURL(new RegExp(`${base}$`));
  await expect(page.getByRole("row").filter({ hasText: "Diwali offer" })).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "Festive copy" })).toBeVisible();
  expect((await copied()).design.blocks).toHaveLength(4);
});
