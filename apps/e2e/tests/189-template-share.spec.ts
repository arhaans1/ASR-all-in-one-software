import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/HIERARCHY.md "Share links": one agency shares a template by link; another agency imports a copy without secrets.
test("templates: share a template by link and import it into another agency", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Sharer");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  await db`insert into custom_values (agency_id, sub_account_id, key, name, value) values (${agencyId}, ${subAccountId}, 'zoom_link', 'Zoom link', 'https://zoom.example/secret')`;

  await page.goto(`/agency/${agencyId}/templates`);
  await page.getByRole("button", { name: "New template" }).first().click();
  const nt = page.getByRole("dialog");
  await nt.getByLabel("Name").fill("Coach starter");
  await nt.getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();

  const card = page.locator("div.rounded-xl").filter({ hasText: "Coach starter" }).last();
  await card.getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog");
  await share.getByRole("button", { name: "Turn on share link" }).click();
  const linkBox = share.getByLabel("Share link");
  await expect(linkBox).toHaveValue(/\/templates\/shared\/[0-9a-f]{64}$/);
  const link = await linkBox.inputValue();
  await share.getByRole("button", { name: "Close" }).first().click();
  await expect(card).toContainText("shared by link");

  // Someone in another agency opens the link and imports it.
  const other = await (await browser.newContext()).newPage();
  const { agencyId: otherAgency } = await newWorkspace(other, "Importer");
  await other.goto(new URL(link).pathname);
  await expect(other.locator("[data-shared-template]")).toHaveText("Coach starter");
  await expect(other.getByText(/shared a template/)).toBeVisible();
  await other.getByRole("button", { name: "Import template" }).click();
  await other.waitForURL(`**/agency/${otherAgency}/templates`);
  const imported = other.locator("div.rounded-xl").filter({ hasText: "Coach starter" }).last();
  await expect(imported).toContainText("Imported from Coach starter ·");
  const [copy] = await db<{ contents: unknown }[]>`select contents from snapshots where agency_id = ${otherAgency}`;
  expect(JSON.stringify(copy!.contents)).not.toContain("zoom.example/secret");

  // Importing again from the Templates page (pasting the link) adds a second copy with its own name.
  await other.getByRole("button", { name: "Import from a link" }).click();
  const imp = other.getByRole("dialog");
  await imp.getByLabel("Share link").fill(link);
  await imp.getByRole("button", { name: "Import template" }).click();
  await expect(other.getByText("Coach starter (shared)")).toBeVisible();

  // Stopping sharing breaks the link.
  await card.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop sharing" }).click();
  await expect(page.getByText("Sharing stopped: the link no longer works.")).toBeVisible();
  await other.goto(new URL(link).pathname);
  await expect(other.getByRole("heading", { name: "This link doesn't work" })).toBeVisible();
});
