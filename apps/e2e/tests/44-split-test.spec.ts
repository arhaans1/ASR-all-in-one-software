import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

const text = (heading: string) => [{ id: "t1", type: "text", heading, body: "Book your visit this week." }];

async function publish(page: Page, subAccountId: string, pageId: string) {
  await page.goto(`/s/${subAccountId}/pages/${pageId}`);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
}

test("pages: an A/B test splits visitors between two versions, each keeps theirs, and ending it with B as the winner makes B the page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Split");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Whitening offer");
  await dialog.getByLabel("Web address").fill("smile-ab");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json(text("Version A heading"))}::jsonb) where id = ${pageId}`;
  await publish(page, subAccountId, pageId);

  // Start a test with a copy of the page as B: until B is published, everyone sees A.
  await page.goto(`/s/${subAccountId}/pages/${pageId}/split-test`);
  await page.getByRole("button", { name: "Start test" }).click();
  await expect(page.getByText("Test started with a copy of this page as B.")).toBeVisible();
  await expect(page.getByText(/Version B isn.t published yet, so everyone sees A/)).toBeVisible();
  const [t] = await db`select variant_page_id from page_ab_tests where page_id = ${pageId} and status = 'running'`;
  const variantId = t!.variant_page_id as string;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json(text("Version B heading"))}::jsonb) where id = ${variantId}`;
  await publish(page, subAccountId, variantId);

  // Twelve visitors, each in their own browser: they're split, and a visitor sees the same version again.
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) {
    const ctx = await browser.newContext();
    const visitor = await ctx.newPage();
    await visitor.goto(`/p/${subAccountId}/smile-ab`);
    const heading = (await visitor.getByRole("heading", { name: /^Version [AB] heading$/ }).textContent())!;
    seen.push(heading);
    await visitor.reload();
    await expect(visitor.getByRole("heading", { name: heading })).toBeVisible();
    await ctx.close();
  }
  expect(seen.filter((h) => h.includes("A")).length).toBeGreaterThan(0);
  expect(seen.filter((h) => h.includes("B")).length).toBeGreaterThan(0);

  // The test counts them.
  await page.goto(`/s/${subAccountId}/pages/${pageId}/split-test`);
  const visitors = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Visitors", exact: true }) });
  const a = seen.filter((h) => h.includes("A")).length;
  await expect(visitors.getByRole("cell").nth(1)).toHaveText(String(a));
  await expect(visitors.getByRole("cell").nth(2)).toHaveText(String(12 - a));
  await expect(page.getByText(/Keep it running: each version needs at least \d+ visitors/)).toBeVisible();

  // End it with B as the winner, copying B's design into the page.
  await page.getByRole("button", { name: "End test" }).click();
  const end = page.getByRole("dialog");
  await end.getByLabel("Winner").selectOption("b");
  await end.getByLabel("If B wins, copy B's design into this page").check();
  await end.getByRole("button", { name: "End test" }).click();
  await expect(page.getByText("Test ended. Page A now shows B's design.")).toBeVisible();
  const past = page.getByRole("row").filter({ hasText: "Whitening offer" });
  await expect(past.getByRole("cell").last()).toHaveText("B");
  await expect(page.getByRole("button", { name: "Start test" })).toBeVisible();

  // A visitor who saw A before now gets B's design at the same address.
  const ctx = await browser.newContext();
  const visitor = await ctx.newPage();
  await visitor.goto(`/p/${subAccountId}/smile-ab`);
  await expect(visitor.getByRole("heading", { name: "Version B heading" })).toBeVisible();
  await ctx.close();
});
