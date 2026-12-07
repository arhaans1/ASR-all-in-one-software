import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

test("pages: Steps, Team and Social links sections: set up in the editor, shown on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "StepsTeam");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("About");
  await dialog.getByLabel("Web address").fill("about-team");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "About us", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });
  const add = page.getByRole("dialog", { name: "Add a section" });

  // Steps can also be written by the AI; Team and Social links need real people and profiles, so they're blank only.
  await page.getByRole("button", { name: "Add section" }).first().click();
  const types = add.getByRole("combobox", { name: "Section type" });
  await expect(types.locator("option", { hasText: "Steps" })).toHaveCount(1);
  await expect(types.locator("option", { hasText: "Team" })).toHaveCount(0);
  await expect(types.locator("option", { hasText: "Social links" })).toHaveCount(0);
  await add.getByRole("button", { name: "Steps", exact: true }).click();
  await expect(section("Steps").getByText("How it works")).toBeVisible();
  await expect(section("Steps").getByRole("button", { name: "Rewrite with AI" })).toHaveCount(1);

  // A team of three: one with a photo, one with a short bio, one with neither (shows its first letter).
  await section("Steps").getByRole("button", { name: "Add section" }).click();
  await add.getByRole("button", { name: "Team", exact: true }).click();
  await expect(section("Team").getByRole("button", { name: "Rewrite with AI" })).toHaveCount(0);
  await section("Team").getByRole("button", { name: "Links, images & items" }).click();
  const team = page.getByRole("dialog", { name: "Team settings" });
  await team.getByRole("textbox", { name: "Image link (https://…)" }).nth(0).fill("https://images.example.com/priya.jpg");
  await team.getByRole("button", { name: "+ Add short bio" }).nth(1).click();
  await team.getByRole("textbox", { name: "Short bio" }).fill("Ten years of helping families.");
  await page.keyboard.press("Escape");

  // Social links: Instagram and WhatsApp get links; Facebook stays empty (left out live), YouTube becomes LinkedIn.
  await section("Team").getByRole("button", { name: "Add section" }).click();
  await add.getByRole("button", { name: "Social links", exact: true }).click();
  await section("Social links").getByRole("button", { name: "Links, images & items" }).click();
  const social = page.getByRole("dialog", { name: "Social links settings" });
  await social.getByRole("textbox", { name: "Link", exact: true }).nth(0).fill("https://instagram.com/clinic");
  await social.getByRole("combobox", { name: "Network" }).nth(2).selectOption({ label: "LinkedIn" });
  await social.getByRole("textbox", { name: "Link", exact: true }).nth(2).fill("https://linkedin.com/company/clinic");
  await page.keyboard.press("Escape");

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const saved = await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const social = (row!.content.sections as { type: string; links?: { network: string; href: string }[] }[]).find((s) => s.type === "social");
    return social?.links?.[2]?.href ? row!.content.sections : undefined;
  }, "the saved sections");
  expect(saved.map((s: { type: string }) => s.type)).toEqual(["text", "steps", "team", "social"]);
  expect(saved[3].links).toEqual([
    { network: "instagram", href: "https://instagram.com/clinic" },
    { network: "facebook", href: "" },
    { network: "linkedin", href: "https://linkedin.com/company/clinic" },
  ]);

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/about-team`);
  // Steps are a numbered list.
  const steps = visitor.getByRole("list").filter({ hasText: "Book a call" });
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  await expect(steps.getByRole("listitem").nth(1)).toContainText("2Get your plan");

  await expect(visitor.getByRole("heading", { name: "Meet the team" })).toBeVisible();
  await expect(visitor.getByRole("img", { name: "Name 1" })).toHaveAttribute("src", "https://images.example.com/priya.jpg");
  await expect(visitor.getByText("Ten years of helping families.")).toBeVisible();
  await expect(visitor.getByText("Add an image link")).toHaveCount(0);

  const links = visitor.getByRole("list").filter({ hasText: "Instagram" });
  await expect(links.getByRole("link")).toHaveCount(2);
  await expect(links.getByRole("link", { name: "Instagram" })).toHaveAttribute("href", "https://instagram.com/clinic");
  await expect(links.getByRole("link", { name: "LinkedIn" })).toHaveAttribute("target", "_blank");
  await expect(visitor.getByText("Facebook")).toHaveCount(0);
});
