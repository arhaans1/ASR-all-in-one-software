import { expect, test } from "@playwright/test";
import { createClientAccount, db, newWorkspace } from "./helpers";

test("Copy funnel to another client account: a draft there with the same name and addresses", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "CopyAcct");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  const otherId = await createClientAccount(page, agencyId, "CopyAcct Dental");

  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /^Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const originalId = /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.locator("ol > li").first()).toBeVisible();

  await page.getByRole("button", { name: "Copy to account" }).click();
  const dialog = page.getByRole("dialog", { name: "Copy to another client account" });
  await dialog.getByLabel("Client account").selectOption({ label: "CopyAcct Dental" });
  await dialog.getByRole("button", { name: "Copy funnel" }).click();
  await expect(page.getByText('Copied as a draft: "Free guide" in the other account.')).toBeVisible();
  await expect(dialog).toBeHidden();

  // The copy is in the other account, a draft, with the original's steps and page addresses there.
  const [copy] = await db<{ id: string; status: string; assets: { formIds: string[] } }[]>`select id, status, assets from funnels where sub_account_id = ${otherId}`;
  expect(copy!.status).toBe("draft");
  const slugs = async (funnelId: string) =>
    (await db<{ slug: string }[]>`select p.slug from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${funnelId} order by s.position`).map((r) => r.slug);
  expect(await slugs(copy!.id)).toEqual(await slugs(originalId));
  const forms = await db<{ sub_account_id: string; status: string }[]>`select sub_account_id, status from forms where id = any(${copy!.assets.formIds})`;
  expect(forms.length).toBeGreaterThan(0);
  expect(forms.every((f) => f.sub_account_id === otherId && f.status === "paused")).toBe(true);

  await page.goto(`/s/${otherId}/funnels/${copy!.id}`);
  await expect(page.getByRole("heading", { name: "Free guide" })).toBeVisible();
});
