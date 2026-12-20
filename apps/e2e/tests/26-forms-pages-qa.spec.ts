import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("forms: a Full name field fills the contact's first and last name", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "FullName");
  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Callback");
  await page.getByRole("dialog").getByLabel("Accept responses right away").check();
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // One "Full name" box instead of the starting "First name".
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "Full name" }).click();
  await page.locator("ul > li").filter({ has: page.getByText("First name", { exact: true }) }).first().getByRole("button", { name: "Remove field" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  const visitor = await browser.newPage();
  const email = `${unique("full")}@gmail.com`;
  await visitor.goto(`/f/${formId}`);
  const name = visitor.getByRole("textbox", { name: /^Full name/ });
  await expect(name).toHaveAttribute("autocomplete", "name");
  await name.fill("Priya  Devi Sharma");
  await visitor.getByRole("textbox", { name: /^Email/ }).fill(email);
  const phone = visitor.getByRole("textbox", { name: /^Phone/ });
  if (await phone.count()) await phone.fill("98450 00033");
  await visitor.getByRole("button", { name: /Submit|Send|Next|Continue/ }).click();
  const contact = await eventually(async () => (await db`select first_name, last_name from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  expect(contact).toMatchObject({ first_name: "Priya", last_name: "Devi Sharma" });
});

test("pages: choose the web address at creation, preview the unpublished draft, custom code gets the page's font", async ({ page, context }) => {
  const { subAccountId } = await newWorkspace(page, "PagesQa");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Whitening offer");
  await dialog.getByLabel("Web address").fill("smile-2026");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByText("/smile-2026")).toBeVisible();
  expect((await db`select slug, published_at from pages where id = ${pageId}`)[0]).toMatchObject({ slug: "smile-2026", published_at: null });

  // A custom code section with no styles of its own (pasted in the section's settings in the app).
  await db`update pages set content = jsonb_set(content, '{sections}', (content->'sections') || ${db.json([{ id: "code1", type: "code", html: "<p id='hello'>Hello from custom code</p>" }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  // Every editor button (the section toolbars' icon buttons included) has a name for screen readers.
  await expect(page.getByRole("button", { name: "Move down" }).first()).toBeAttached();
  const unnamed = await page.locator("main button").evaluateAll((els) =>
    els.filter((b) => !(b.getAttribute("aria-label") || b.getAttribute("title") || b.getAttribute("aria-labelledby") || b.textContent?.trim())).map((b) => b.outerHTML.slice(0, 120)),
  );
  expect(unnamed).toEqual([]);

  // Not published, so no "View live", but Preview opens the draft in a new tab.
  await expect(page.getByRole("link", { name: "View live" })).toHaveCount(0);
  const [preview] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "Preview" }).click()]);
  await preview.waitForLoadState();
  expect(preview.url()).toContain(`/preview/${subAccountId}/${pageId}`);
  await expect(preview.getByRole("status")).toContainText("Preview of your draft (not published yet)");
  await expect(preview.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

  // The code frame starts from the page's font and spacing instead of the browser's bare Times with no padding.
  const frame = preview.frameLocator('iframe[title="Custom section"]');
  await expect(frame.locator("#hello")).toHaveText("Hello from custom code");
  const style = await frame.locator("body").evaluate((b) => {
    const s = getComputedStyle(b);
    return { font: s.fontFamily, padding: s.paddingTop };
  });
  expect(style.font).toContain("system-ui");
  expect(style.font).not.toMatch(/^"?Times/);
  expect(style.padding).toBe("32px");

  // The public address still shows nothing until it's published.
  const anon = await page.context().browser()!.newPage();
  const res = await anon.goto(`/p/${subAccountId}/smile-2026`);
  expect(res?.status()).toBe(404);

  // Signed-out people can't open the preview.
  await anon.goto(`/preview/${subAccountId}/${pageId}`);
  await expect(anon).toHaveURL(/\/login/);
});
