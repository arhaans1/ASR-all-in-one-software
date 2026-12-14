import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function createFunnel(page: Page, subAccountId: string, name: string) {
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /^Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  return /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

const steps = (page: Page) => page.locator("ol[data-steps] > li");

test("Funnel Steps tab: switch steps without a reload, quick settings drawer, move a step to another funnel", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Panel");
  const other = await createFunnel(page, subAccountId, "Other funnel");
  const funnelId = await createFunnel(page, subAccountId, "Free guide");
  const names = await steps(page).locator("[data-step-name]").allTextContents();
  expect(names.length).toBeGreaterThanOrEqual(2);
  const [first, second] = names as [string, string];

  // The first step is selected; clicking another switches the panel in place (no navigation) and keeps it in the address.
  await expect(page.locator(`[data-step-panel="${first}"]`)).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __kept: number }).__kept = 1));
  await steps(page).nth(1).locator("[data-step-name]").click();
  await expect(page.locator(`[data-step-panel="${second}"]`)).toBeVisible();
  await page.getByRole("navigation", { name: "Step sections" }).getByRole("button", { name: "Page settings" }).click();
  await expect(page.locator(`[data-step-panel="${second}"]`).getByLabel("Search title")).toBeVisible();
  await page.getByRole("navigation", { name: "Step sections" }).getByRole("button", { name: "Tracking" }).click();
  await expect(page.locator(`[data-step-panel="${second}"]`)).toContainText("Events from this page");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  await expect(page).toHaveURL(/step=[0-9a-f-]{36}.*panel=tracking/);

  // The gear opens the quick settings drawer; one save changes the name and the search details.
  await steps(page).nth(0).getByRole("button", { name: `Quick settings for "${first}"` }).click();
  const drawer = page.getByRole("dialog", { name: `Quick settings: ${first}` });
  await drawer.getByLabel("Step name").fill("Get the guide");
  await drawer.getByLabel("Search title").fill("Free guide: 7 habits");
  await drawer.getByLabel("Social share image").fill("https://cdn.example.com/guide.png");
  await drawer.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await expect(drawer).toBeHidden();
  await expect(steps(page).nth(0)).toContainText("Get the guide");
  const [seo] = await db<{ seo: { title: string; image: string } }[]>`
    select p.content -> 'seo' as seo from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${funnelId} order by s.position limit 1`;
  expect(seo!.seo).toMatchObject({ title: "Free guide: 7 habits", image: "https://cdn.example.com/guide.png" });

  // A changed address in the drawer warns that the old one redirects.
  await steps(page).nth(0).getByRole("button", { name: 'Quick settings for "Get the guide"' }).click();
  await page.getByRole("dialog").getByLabel("Web address").fill("seven-habits");
  await expect(page.getByRole("dialog").getByText(/will send visitors here \(308\)/)).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  // The pencil on a published step: the old address answers 308 to the new one, keeping the query string.
  const [firstPage] = await db<{ id: string; slug: string }[]>`
    select p.id, p.slug from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${funnelId} order by s.position limit 1`;
  await db`update pages set published_content = content, published_at = now() where id = ${firstPage!.id}`;
  await steps(page).nth(0).getByRole("button", { name: 'Change the address of "Get the guide"' }).click();
  await steps(page).nth(0).getByLabel("Web address").fill("habits-guide");
  await steps(page).nth(0).getByLabel("Web address").press("Enter");
  await expect(page.getByText("Address changed. The old one now sends visitors here.")).toBeVisible();
  const moved308 = await page.request.get(`/p/${subAccountId}/${firstPage!.slug}?utm_source=ad&fbclid=x1`, { maxRedirects: 0 });
  expect(moved308.status()).toBe(308);
  expect(moved308.headers().location).toContain(`/p/${subAccountId}/habits-guide?utm_source=ad&fbclid=x1`);
  expect((await page.request.get(`/p/${subAccountId}/habits-guide`)).status()).toBe(200);

  // Copy the second step to the other funnel: the copy is its last step, the original stays here.
  await steps(page).nth(1).getByRole("button", { name: `More actions for "${second}"` }).click();
  await page.getByRole("menuitem", { name: "Copy to another funnel" }).click();
  await page.getByRole("dialog").getByLabel("Funnel").selectOption({ label: "Other funnel" });
  await page.getByRole("dialog").getByRole("button", { name: "Copy step" }).click();
  await expect(page.getByText('Copied to "Other funnel".')).toBeVisible();
  await expect(steps(page).filter({ hasText: second })).toHaveCount(1);
  const copied = await db<{ name: string; published_at: Date | null }[]>`
    select s.name, p.published_at from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${other} order by s.position`;
  expect(copied.at(-1)).toEqual({ name: second, published_at: null });
  await db`delete from funnel_steps where funnel_id = ${other} and name = ${second}`;

  // Move the second step to the other funnel.
  await steps(page).nth(1).getByRole("button", { name: `More actions for "${second}"` }).click();
  await page.getByRole("menuitem", { name: "Move to another funnel" }).click();
  await page.getByRole("dialog").getByLabel("Funnel").selectOption({ label: "Other funnel" });
  await page.getByRole("dialog").getByRole("button", { name: "Move step" }).click();
  await expect(page.getByText('Moved to "Other funnel".')).toBeVisible();
  await expect(steps(page).filter({ hasText: second })).toHaveCount(0);
  const moved = await db<{ name: string }[]>`select name from funnel_steps where funnel_id = ${other} order by position`;
  expect(moved.at(-1)!.name).toBe(second);
});
