import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function blankPage(page: Page, subAccountId: string, name: string, slug: string) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill(name);
  await dialog.getByLabel("Web address").fill(slug);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  return /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

test("page editor: copy a section to another page's draft, at the end or the top", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "CopySec");
  const target = await blankPage(page, subAccountId, "Thank you", "copy-thanks");
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t0", type: "text", heading: "Thanks for joining", body: "See you soon." }])}::jsonb) where id = ${target}`;
  const source = await blankPage(page, subAccountId, "Offer", "copy-offer");
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([
    { id: "t1", type: "text", heading: "Our promise", body: "Results in 30 days." },
    { id: "t2", type: "text", heading: "Meet the doctor", body: "Dr. Rao has 20 years of practice." },
  ])}::jsonb) where id = ${source}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });
  const copyTo = async (label: string, where: "At the end" | "At the top") => {
    await section(label).getByRole("button", { name: "Copy to another page" }).click();
    const dialog = page.getByRole("dialog", { name: "Copy to another page" });
    // The page itself isn't offered, only the account's other section pages.
    await expect(dialog.getByLabel("Page").locator("option", { hasText: "Offer" })).toHaveCount(0);
    await dialog.getByLabel("Page").selectOption({ label: "Thank you (/copy-thanks)" });
    await dialog.getByLabel(where).check();
    await dialog.getByRole("button", { name: "Copy section" }).click();
    await expect(page.getByText('Section copied to "Thank you".')).toBeVisible();
    await expect(dialog).toBeHidden();
  };

  await copyTo("Meet the doctor", "At the end");
  await copyTo("Our promise", "At the top");

  // The target's draft has both copies (new ids), and the source page is unchanged.
  const [t] = await db<{ sections: { id: string; heading: string }[]; live: unknown }[]>`
    select content -> 'sections' as sections, published_content as live from pages where id = ${target}`;
  expect(t!.sections.map((s) => s.heading)).toEqual(["Our promise", "Thanks for joining", "Meet the doctor"]);
  expect(t!.sections.map((s) => s.id)).not.toContain("t1");
  expect(t!.sections.map((s) => s.id)).not.toContain("t2");
  expect(t!.live).toBeNull();
  const [s] = await db<{ sections: { id: string }[] }[]>`select content -> 'sections' as sections from pages where id = ${source}`;
  expect(s!.sections.map((x) => x.id)).toEqual(["t1", "t2"]);

  // "Open it" goes to the target page's editor, which shows the copies.
  await section("Our promise").getByRole("button", { name: "Copy to another page" }).click();
  await page.getByRole("dialog", { name: "Copy to another page" }).getByLabel("Page").selectOption({ label: "Thank you (/copy-thanks)" });
  await page.getByRole("dialog", { name: "Copy to another page" }).getByRole("button", { name: "Copy section" }).click();
  // The toasts from the earlier copies are still stacking and animating, so a pointer click can keep missing the button.
  const openIt = page.locator("[data-sonner-toast][data-front=true]").getByRole("button", { name: "Open it" });
  await expect(openIt).toBeVisible();
  await openIt.dispatchEvent("click");
  await page.waitForURL(new RegExp(`pages/${target}`));
  await expect(page.getByText("Meet the doctor", { exact: true })).toBeVisible();
  await expect(page.getByText("Our promise", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Thanks for joining", { exact: true })).toBeVisible();
});
