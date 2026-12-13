import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/AI-BUILDER.md: a whole funnel from one message (servers/mocks.ts `funnelScript`): the funnel, its form and three
// custom HTML steps; the preview's step switcher; the funnel in Funnels; publishing from the chat only after the
// person confirms; and the live funnel: the opt-in form sends the visitor to the thank-you step, which greets them.
test("Build with AI: a whole funnel, browsable, published from the chat", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { subAccountId } = await newWorkspace(page, "BuildFunnel");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"f".repeat(24)}FNL1`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill("Build a free masterclass funnel for a business coach: opt-in, thank-you with a WhatsApp group link and a replay sales page.");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const sessionId = page.url().split("/").at(-1)!;
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 120_000 });

  // The funnel with its three steps in order, each a custom HTML page; the build is about the funnel.
  const [funnel] = await db<{ id: string; status: string }[]>`select id, status from funnels where sub_account_id = ${subAccountId} and name = 'Free masterclass'`;
  expect(funnel, "the build made the funnel").toBeTruthy();
  expect(funnel!.status).toBe("draft");
  const steps = await db<{ name: string; slug: string; html: string | null }[]>`
    select s.name, p.slug, p.content->>'html' as html from funnel_steps s join pages p on p.id = s.page_id
    where s.funnel_id = ${funnel!.id} order by s.position`;
  expect(steps.map((s) => [s.name, s.slug])).toEqual([
    ["Opt-in", "masterclass"],
    ["Thank you", "masterclass-thanks"],
    ["Replay sales page", "masterclass-replay"],
  ]);
  expect(steps.every((s) => s.html?.startsWith("<!DOCTYPE html>"))).toBe(true);
  const forms = await db<{ id: string }[]>`select id from forms where sub_account_id = ${subAccountId} and name = 'Masterclass registration'`;
  expect(forms).toHaveLength(1);
  expect(steps[0]!.html).toContain(`data-asr-form="${forms[0]!.id}"`);
  await expect.poll(async () => (await db<{ target_kind: string; target_id: string; version: number; status: string }[]>`select target_kind, target_id, version, status from ai_build_sessions where id = ${sessionId}`)[0]).toEqual({
    target_kind: "funnel",
    target_id: funnel!.id,
    version: 1,
    status: "idle",
  });

  // The preview lists every step in order and shows each one.
  const switcher = page.getByLabel("Page", { exact: true });
  await expect(switcher.locator("option")).toHaveText(["1. Opt-in", "2. Thank you", "3. Replay sales page"]);
  const preview = page.frameLocator('iframe[title^="Preview"]');
  await switcher.selectOption({ label: "1. Opt-in" });
  await expect(preview.getByRole("heading", { name: "Grow your coaching business" })).toBeVisible({ timeout: 30_000 });
  await switcher.selectOption({ label: "2. Thank you" });
  await expect(preview.getByRole("link", { name: "Join the WhatsApp group" })).toBeVisible({ timeout: 30_000 });
  await switcher.selectOption({ label: "3. Replay sales page" });
  await expect(preview.getByRole("heading", { name: "Watch the replay" })).toBeVisible({ timeout: 30_000 });

  // Publish asks first: nothing goes live until the person confirms in a later message.
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(chat.getByText("Shall I publish it?")).toBeVisible({ timeout: 60_000 });
  expect((await db<{ status: string }[]>`select status from funnels where id = ${funnel!.id}`)[0]!.status).toBe("draft");
  await chat.getByLabel("Message").fill("Yes, publish.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("It's live.")).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await db<{ status: string }[]>`select status from funnels where id = ${funnel!.id}`)[0]!.status).toBe("published");

  // The funnel is in Funnels.
  await page.goto(`/s/${subAccountId}/funnels`);
  await expect(page.getByRole("link", { name: "Free masterclass" }).first()).toBeVisible();

  // Live: the opt-in form moves the visitor on to the thank-you step, which knows their first name.
  const visitor = await browser.newPage();
  const email = `${unique("asha")}@gmail.com`;
  await visitor.goto(`/p/${subAccountId}/masterclass`);
  await visitor.getByLabel("First name").fill("Asha");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Save my seat" }).click();
  await visitor.waitForURL(new RegExp(`/p/${subAccountId}/masterclass-thanks`));
  await expect(visitor.getByRole("heading", { name: "You're in, Asha!" })).toBeVisible();
  const [contact] = await db<{ first_name: string }[]>`select first_name from contacts where sub_account_id = ${subAccountId} and email = ${email}`;
  expect(contact).toEqual({ first_name: "Asha" });
  await visitor.close();
});
