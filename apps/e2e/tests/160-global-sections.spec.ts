import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Global sections": make a section global on one page, add it to another, edit it there and every
// page using it changes; deleting it leaves each page its own copy.
test("pages: global sections are shared between pages and edited in one place", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "GlobalSec");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("radio", { name: "Start blank" }).click();
  await create.getByLabel("Page name").fill("Home");
  await create.getByLabel("Web address").fill("home-gs");
  await create.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const homeId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const footer = { id: "f1", type: "footer", heading: "Sunrise Clinic", body: "MG Road, Pune", links: [] };
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Welcome", body: "Hello." }, footer])}::jsonb) where id = ${homeId}`;
  const [about] = await db`insert into pages (agency_id, sub_account_id, title, slug, content)
    select agency_id, sub_account_id, 'About', 'about-gs', jsonb_set(content, '{sections}', ${db.json([{ id: "t2", type: "text", heading: "About us", body: "Since 2010." }])}::jsonb)
    from pages where id = ${homeId} returning id`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });
  await section("Sunrise Clinic").hover();
  await section("Sunrise Clinic").getByRole("button", { name: "Make global" }).click();
  const make = page.getByRole("dialog", { name: "Make this a global section" });
  await make.getByLabel("Name").fill("Site footer");
  await make.getByRole("button", { name: "Save as global section" }).click();
  await expect(section("Sunrise Clinic").locator("[data-global-badge]")).toContainText("Global: Site footer");
  const [g] = await db`select id from global_sections where name = 'Site footer'`;
  const [home] = await db`select content from pages where id = ${homeId}`;
  expect((home!.content as { sections: { globalId?: string }[] }).sections[1]!.globalId).toBe(g!.id);

  // Add it to About from "Add section".
  await page.goto(`/s/${subAccountId}/pages/${about!.id}`);
  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  await add.locator("[data-global-sections]").getByRole("button", { name: /Site footer/ }).click();
  await expect(section("Sunrise Clinic").locator("[data-global-badge]")).toBeVisible();
  await eventually(async () => {
    const [p] = await db`select content from pages where id = ${about!.id}`;
    return (p!.content as { sections: { globalId?: string }[] }).sections.some((s) => s.globalId === g!.id);
  }, "About saved with the global section");

  // Edit it on About: Home's draft changes too.
  await section("Sunrise Clinic").getByText("Sunrise Clinic", { exact: true }).fill("Sunrise Family Clinic");
  await page.getByText("Since 2010.").click();
  await eventually(async () => {
    const [p] = await db`select content from pages where id = ${homeId}`;
    return (p!.content as { sections: { heading?: string }[] }).sections[1]!.heading === "Sunrise Family Clinic";
  }, "Home's footer updated");

  // Manage: used on 2 pages; delete leaves the copies.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Global sections" }).click();
  const manage = page.getByRole("dialog", { name: "Global sections" });
  await expect(manage.locator("[data-global-row]")).toContainText("on 2 pages");
  await manage.getByRole("button", { name: "Delete Site footer" }).click();
  await page.getByRole("button", { name: "Delete global section" }).click();
  await expect(page.getByText("Global section deleted. Pages kept their copies.")).toBeVisible();
  const pagesNow = await db`select content from pages where id in (${homeId}, ${about!.id})`;
  for (const p of pagesNow) {
    const footers = (p.content as { sections: { type: string; heading?: string; globalId?: string }[] }).sections.filter((s) => s.type === "footer");
    expect(footers).toEqual([expect.objectContaining({ heading: "Sunrise Family Clinic" })]);
    expect(footers[0]!.globalId).toBeUndefined();
  }
  expect(await db`select 1 from global_sections where id = ${g!.id}`).toHaveLength(0);
});
