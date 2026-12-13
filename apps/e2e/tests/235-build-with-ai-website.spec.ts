import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AI-BUILDER.md: a website from the chat (servers/mocks.ts `websiteScript`) is a real website: the pages are in
// it (home page first), the build is about it (top bar, preview), it shows in Websites, and Publish goes live with
// publish_website only after the person confirms. The website's "Edit with AI" then starts a build about the whole site.
test("Build with AI: a website is made as a Website and published as one", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { subAccountId } = await newWorkspace(page, "BuildWebsite");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"w".repeat(24)}WEB1`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill("A dental website for Smile Dental: a home page and an about page.");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const sessionId = page.url().split("/").at(-1)!;
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 120_000 });

  const [site] = await db<{ id: string; home_page_id: string; status: string }[]>`select id, home_page_id, status from websites where sub_account_id = ${subAccountId} and name = 'Smile Dental'`;
  expect(site, "the build made the website").toBeTruthy();
  expect(site!.status).toBe("draft");
  const pages = await db<{ id: string; slug: string }[]>`select id, slug from pages where website_id = ${site!.id} order by slug`;
  expect(pages.map((p) => p.slug)).toEqual(["smile-about", "smile-home"]);
  expect(site!.home_page_id).toBe(pages.find((p) => p.slug === "smile-home")!.id);
  await expect.poll(async () => (await db<{ target_kind: string; target_id: string }[]>`select target_kind, target_id from ai_build_sessions where id = ${sessionId}`)[0]).toEqual({
    target_kind: "website",
    target_id: site!.id,
  });

  // The builder is about the website: its name links to it, and the preview lists its pages, home first.
  await page.reload();
  await expect(page.getByRole("link", { name: "Smile Dental", exact: true })).toHaveAttribute("href", `/s/${subAccountId}/websites/${site!.id}`);
  await expect(page.getByLabel("Page", { exact: true }).locator("option")).toHaveText(["Home", "About us"]);

  // Publishing asks first, then publishes the whole site.
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(chat.getByText("Shall I publish it?")).toBeVisible({ timeout: 60_000 });
  expect((await db<{ status: string }[]>`select status from websites where id = ${site!.id}`)[0]!.status).toBe("draft");
  await chat.getByLabel("Message").fill("Yes, publish.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("It's live.")).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await db<{ status: string }[]>`select status from websites where id = ${site!.id}`)[0]!.status).toBe("published");

  await page.goto(`/s/${subAccountId}/websites`);
  await expect(page.getByRole("link", { name: "Smile Dental" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Build with AI" })).toHaveAttribute("href", `/s/${subAccountId}/build?target=website`);

  // The website's "Edit with AI" starts a build about the whole site, listing the earlier one; its context has the pages.
  await page.goto(`/s/${subAccountId}/websites/${site!.id}`);
  await page.getByRole("link", { name: "Edit with AI" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build\\?page=${site!.home_page_id}`));
  await expect(page.getByRole("heading", { name: "Edit “Smile Dental” with AI" })).toBeVisible();
  await expect(page.getByRole("link", { name: /A dental website for Smile Dental/ })).toBeVisible();
  await page.getByLabel("What should change?").fill("Make the home page warmer.");
  await page.getByRole("button", { name: "Start editing" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}`));
  const editId = /build\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  expect(editId).not.toBe(sessionId);
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 60_000 });
  const [edit] = await db<{ target_kind: string; target_id: string; title: string }[]>`select target_kind, target_id, title from ai_build_sessions where id = ${editId}`;
  expect(edit).toEqual({ target_kind: "website", target_id: site!.id, title: "Edit Smile Dental" });
  await expect.poll(async () => (await db<{ html: string }[]>`select content->>'html' as html from pages where id = ${site!.home_page_id}`)[0]!.html).toContain("Gentle, unhurried dental care in Pune");

  // Live: both pages, linked by their own menu.
  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/smile-home`);
  await expect(visitor.getByRole("heading", { name: "Gentle dental care in Pune" })).toBeVisible();
  await visitor.getByRole("link", { name: "About us" }).click();
  await visitor.waitForURL(new RegExp(`/p/${subAccountId}/smile-about`));
  await expect(visitor.getByRole("heading", { name: "Meet Dr. Mehta" })).toBeVisible();
  await visitor.close();
});
