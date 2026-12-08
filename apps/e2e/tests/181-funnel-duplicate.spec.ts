import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("Duplicate funnel: a draft copy with its own pages, forms and automations opens", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "DupFunnel");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /^Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const originalId = /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.locator("ol > li").first()).toBeVisible();
  const [steps] = await db<{ n: number }[]>`select count(*)::int as n from funnel_steps where funnel_id = ${originalId}`;

  await page.getByRole("button", { name: "Duplicate", exact: true }).click();
  await page.waitForURL((url) => /funnels\/[0-9a-f-]{36}/.test(url.pathname) && !url.pathname.includes(originalId), { timeout: 30_000 });
  const copyId = /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByRole("heading", { name: "Free guide (copy)" })).toBeVisible();
  await expect(page.locator("ol > li")).toHaveCount(steps!.n);
  await expect(page.locator("ol > li").first().locator("span.font-mono")).toHaveText(/^\/free-guide-copy/);

  // Its own pages, paused forms and draft automations; none shared with the original.
  const [f] = await db<{ status: string; assets: { formIds: string[]; workflowIds: string[] } }[]>`select status, assets from funnels where id = ${copyId}`;
  expect(f!.status).toBe("draft");
  const [o] = await db<{ assets: { formIds: string[]; workflowIds: string[] } }[]>`select assets from funnels where id = ${originalId}`;
  expect(f!.assets.formIds.some((id) => o!.assets.formIds.includes(id))).toBe(false);
  const formStatus = await db<{ status: string }[]>`select status from forms where id = any(${f!.assets.formIds})`;
  expect(formStatus.every((x) => x.status === "paused")).toBe(true);
  const wfStatus = await db<{ status: string }[]>`select status from workflows where id = any(${f!.assets.workflowIds})`;
  expect(wfStatus.length).toBe(o!.assets.workflowIds.length);
  expect(wfStatus.every((x) => x.status === "draft")).toBe(true);
});
