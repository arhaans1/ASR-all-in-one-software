import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

const content = (heading: string) => ({ theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [{ id: "s1", type: "text", heading, body: "Body" }] });

test("Version history: earlier drafts and published copies are listed; Restore puts one back into the draft", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Versions");
  const [p] = await db<{ id: string }[]>`
    insert into pages (agency_id, sub_account_id, title, slug, content) values (${agencyId}, ${subAccountId}, 'Home', 'home', ${db.json(content("First headline"))}) returning id`;
  // Two saves more than 10 minutes apart, then a publish.
  await db`update pages set content = ${db.json(content("Second headline"))} where id = ${p!.id}`;
  await db`update page_versions set created_at = created_at - interval '11 minutes' where page_id = ${p!.id}`;
  await db`update pages set content = ${db.json(content("Third headline"))} where id = ${p!.id}`;
  await db`update pages set published_content = content, published_at = now() where id = ${p!.id}`;

  await page.goto(`/s/${subAccountId}/pages/${p!.id}`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await page.waitForURL(/\/history$/);
  const rows = page.getByTestId("page-versions").locator("li");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Published");
  await expect(rows.nth(2)).toContainText("1 section: text");

  // Restore the oldest (the first headline): it's back in the draft, the live page is unchanged, and the replaced
  // draft is kept as "Before a restore".
  page.once("dialog", (d) => void d.accept());
  await rows.nth(2).getByRole("button", { name: /^Restore/ }).click();
  await expect(page.getByText("Version restored into the draft.")).toBeVisible();
  const [row] = await db<{ draft: string; live: string }[]>`
    select content -> 'sections' -> 0 ->> 'heading' as draft, published_content -> 'sections' -> 0 ->> 'heading' as live from pages where id = ${p!.id}`;
  expect(row).toEqual({ draft: "First headline", live: "Third headline" });
  await page.reload();
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Before a restore");
});
