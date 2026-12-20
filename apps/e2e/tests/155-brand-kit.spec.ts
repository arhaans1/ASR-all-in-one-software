import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/BRAND-KIT.md: Settings → Brand kit; new pages and forms start from it and the page editor offers its colours.
test("brand kit: saved in Settings, new pages and forms start from it, the page editor offers its colours", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BrandKit");
  await page.goto(`/s/${subAccountId}/profile?tab=brand`);
  await page.getByRole("textbox", { name: /^Colours/ }).fill("#1F6FEB, f97316");
  await page.getByLabel("Page font").selectOption({ label: "Classic" });
  await page.getByLabel("Tagline").fill("Healthy smiles for the whole family");
  await page.getByLabel("Tone of voice").fill("Warm and simple. No jargon.");
  await page.getByRole("button", { name: "Save brand kit" }).click();
  await expect(page.getByText("Brand kit saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: /^Colours/ })).toHaveValue("#1f6feb, #f97316");
  await expect(page.getByText("#1f6feb (main)")).toBeVisible();

  // A blank page starts in the main colour and the kit's font; the editor offers the other colour.
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Home");
  await dialog.getByLabel("Web address").fill(`home-${Date.now().toString(36)}`);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const theme = async () => (await db<{ t: { primaryColor: string; font: string } }[]>`select content->'theme' as t from pages where id = ${pageId}`)[0]!.t;
  expect(await theme()).toMatchObject({ primaryColor: "#1f6feb", font: "serif" });
  await expect(page.getByLabel("Font")).toHaveValue("serif");
  await expect(page.getByRole("button", { name: "Use brand colour #1f6feb" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Use brand colour #f97316" }).click();
  await expect(page.getByRole("button", { name: "Use brand colour #f97316" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await theme()).primaryColor).toBe("#f97316");

  // A new form takes the main colour.
  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Enquiry");
  await page.getByRole("dialog").getByLabel("Accept responses right away").check();
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const [f] = await db<{ c: string }[]>`select settings->>'primaryColor' as c from forms where id = ${formId}`;
  expect(f!.c).toBe("#1f6feb");
});
