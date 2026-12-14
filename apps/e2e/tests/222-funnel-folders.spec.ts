import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function createFunnel(page: Page, subAccountId: string, kind: string, name: string) {
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: new RegExp(`^${kind}`) }).click();
  await page.getByLabel("Funnel name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  return /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

test("Funnels list: folders, drag a funnel onto a folder, Live / Drafts views and search by page address", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Folders");
  const a = await createFunnel(page, subAccountId, "Lead magnet", "Masterclass A");
  await page.getByRole("button", { name: "Publish funnel" }).click();
  const anyway = page.getByRole("button", { name: "Publish anyway" });
  await expect(anyway.or(page.getByRole("button", { name: "Unpublish" }))).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const b = await createFunnel(page, subAccountId, "Lead magnet", "Masterclass B");
  await createFunnel(page, subAccountId, "Lead magnet", "Other offer");

  await page.goto(`/s/${subAccountId}/funnels`);
  const table = page.getByTestId("funnels-table");
  await expect(table.getByRole("row")).toHaveCount(4); // header + 3
  await expect(page.getByTestId("funnels-kpis")).toContainText("Visitors");

  // A new folder, then drag both masterclasses onto it.
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Masterclasses");
  await page.getByRole("dialog").getByRole("button", { name: "Add folder" }).click();
  const folder = page.locator('aside [data-folder-nav^="folder:"]', { hasText: "Masterclasses" });
  await expect(folder).toContainText("0");
  for (const name of ["Masterclass A", "Masterclass B"]) {
    await table.locator(`tr[data-funnel-row="${name}"]`).dragTo(folder);
    await expect(page.getByText(/Moved 1 funnel to Masterclasses/).last()).toBeVisible();
    // The list re-sorts once the move is saved; wait for it before the next drag.
    await expect(table.locator(`tr[data-funnel-row="${name}"]`)).toContainText("Masterclasses");
  }
  await expect(folder).toContainText("2");
  const rows = await db<{ id: string }[]>`select f.id from funnels f join asset_folders af on af.id = f.folder_id where af.name = 'Masterclasses' and f.sub_account_id = ${subAccountId}`;
  expect(rows.map((r) => r.id).sort()).toEqual([a, b].sort());

  // The folder view shows only its funnels; Live narrows to the published one.
  await folder.click();
  await expect(page.getByTestId("funnels-view-title")).toContainText("Masterclasses · 2");
  await page.getByRole("combobox", { name: "Status" }).selectOption("live");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("Masterclass A");
  await expect(page.getByTestId("funnels-view-title")).toContainText("Masterclasses · 1");
  await page.locator('[data-folder-nav="live"]').click();
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.locator('[data-folder-nav="draft"]').click();
  await expect(table.getByRole("row")).toHaveCount(3);

  // Search by one of the funnel's page addresses.
  const [p] = await db<{ slug: string }[]>`select p.slug from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${b} order by s.position limit 1`;
  await page.locator('[data-folder-nav="all"]').click();
  await page.getByPlaceholder("Search by name, page address or domain").fill(p!.slug);
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("Masterclass B");

  // Deleting the folder keeps its funnels.
  await page.getByPlaceholder("Search by name, page address or domain").fill("");
  page.once("dialog", (d) => d.accept());
  await folder.hover();
  await page.getByRole("button", { name: "Masterclasses folder options" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await expect(folder).toHaveCount(0);
  const [left] = await db<{ n: number }[]>`select count(*)::int as n from funnels where sub_account_id = ${subAccountId}`;
  expect(left!.n).toBe(3);

  // Tick every funnel shown, untick one, and delete the other two together: their pages stay.
  const pagesBefore = await db<{ n: number }[]>`select count(*)::int as n from pages where sub_account_id = ${subAccountId}`;
  await table.getByRole("checkbox", { name: "Select every funnel shown" }).check();
  await expect(page.getByText("3 selected")).toBeVisible();
  await table.getByRole("checkbox", { name: "Select Masterclass A" }).uncheck();
  await page.getByRole("button", { name: "Delete…" }).click();
  await expect(page.getByRole("dialog")).toContainText("Delete 2 funnels?");
  await page.getByRole("dialog").getByRole("button", { name: "Delete funnels" }).click();
  await expect(page.getByText("2 funnels deleted. Their pages are kept.")).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(2);
  const rest = await db<{ id: string }[]>`select id from funnels where sub_account_id = ${subAccountId}`;
  expect(rest.map((r) => r.id)).toEqual([a]);
  const pagesAfter = await db<{ n: number }[]>`select count(*)::int as n from pages where sub_account_id = ${subAccountId}`;
  expect(pagesAfter[0]!.n).toBe(pagesBefore[0]!.n);

  // Grid view: cards can be ticked too (one by one or all shown), for the same bulk bar.
  await page.getByRole("button", { name: "Grid view" }).click();
  const grid = page.getByTestId("funnels-grid");
  await grid.getByRole("checkbox", { name: "Select Masterclass A" }).check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await grid.getByRole("checkbox", { name: "Select Masterclass A" }).uncheck();
  await expect(page.getByText("1 selected")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Select every funnel shown" }).check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete…" })).toBeVisible();
});
