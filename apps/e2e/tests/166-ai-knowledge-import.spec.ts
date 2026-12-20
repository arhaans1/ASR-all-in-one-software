import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * AI replies → Business details → "Add from a page": the words of one of the account's pages go into the box (links,
 * images and settings left out) for the team to trim before saving; a website address must be a public https page.
 */
test("AI replies: add business details from one of the account's pages", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "AiKb");

  // A page with a hero, prices and an FAQ (set up directly: the editor itself has its own specs).
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("radio", { name: "Start blank" }).click();
  await create.getByLabel("Page name").fill("Pricing");
  await create.getByLabel("Web address").fill("pricing");
  await create.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = page.url().match(/pages\/([0-9a-f-]{36})/)![1]!;
  const sections = [
    { id: "h1", type: "hero", eyebrow: null, heading: "Teeth whitening in one visit", subheading: "Open Monday to Saturday, 9 am to 7 pm", ctaLabel: "Book a visit", ctaHref: "https://smile.example.com/book", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: "https://cdn.example.com/hero.png", align: "center" },
    { id: "f1", type: "faq", heading: "Questions", items: [{ question: "How much is whitening?", answer: "₹4,999 per session." }] },
  ];
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json(sections)}) where id = ${pageId}`;

  await page.goto(`/s/${subAccountId}/conversations/channels?tab=chat`);
  await page.getByRole("button", { name: "Set up AI replies" }).click();
  const dialog = page.getByRole("dialog", { name: "AI replies" });
  const details = dialog.getByLabel("Business details");
  await details.fill("We are Smile Dental in Pune.");
  const importer = dialog.getByTestId("ai-knowledge-import");
  await expect(importer.getByLabel("Page")).toHaveValue(pageId);
  await importer.getByRole("button", { name: "Add text" }).click();
  await expect(importer.getByRole("status")).toContainText('Added the text of "Pricing"');
  const text = await details.inputValue();
  expect(text).toContain("We are Smile Dental in Pune.\n\nFrom Pricing:\nTeeth whitening in one visit\nOpen Monday to Saturday, 9 am to 7 pm");
  expect(text).toContain("How much is whitening?\n₹4,999 per session.");
  expect(text).not.toMatch(/https?:|hero\.png|center/);

  // A website address: only public https pages (nothing outside is reached in tests).
  await importer.getByLabel("Add from").selectOption("url");
  await importer.getByLabel("Website address").fill("http://smile.example.com");
  await importer.getByRole("button", { name: "Add text" }).click();
  await expect(importer.getByRole("alert")).toHaveText("Only https:// addresses are allowed.");
  await importer.getByLabel("Website address").fill("https://localhost/admin");
  await importer.getByRole("button", { name: "Add text" }).click();
  await expect(importer.getByRole("alert")).toHaveText("That address isn't public.");
  expect(await details.inputValue()).toBe(text); // nothing added

  // Saved as the business details.
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  const [row] = await db<{ knowledge: string }[]>`select knowledge from conversation_ai where sub_account_id = ${subAccountId}`;
  expect(row!.knowledge.replace(/\r\n/g, "\n")).toBe(text); // a form post sends line breaks as \r\n
});
