import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AI-BUILDER.md "Builder blocks": a builder-blocks build makes a funnel from a template (servers/mocks.ts), then
// changes the whole funnel's look in one call (set_funnel_look). Every page of the funnel takes the new brand colour,
// the chat card says so, and "Undo this change" puts each page back from the build's history.
test("Build with AI: a builder-blocks funnel recoloured in one call, and Undo puts every page back", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuildFunnelLook");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"g".repeat(24)}LOOK`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/build`);
  await page.getByRole("radio", { name: /Builder blocks/ }).check();
  await page.getByLabel("What should we build?").fill("Build a builder-blocks lead magnet funnel.");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. The funnel is ready.")).toBeVisible({ timeout: 60_000 });
  // The reply streams before the turn is saved: its Undo button shows once the version is.
  await expect(chat.getByRole("button", { name: "Undo this change" })).toHaveCount(1, { timeout: 30_000 });

  const [funnel] = await db<{ id: string }[]>`select id from funnels where sub_account_id = ${subAccountId} and name = 'Yoga guide funnel'`;
  expect(funnel, "the build made the funnel").toBeTruthy();
  const colours = async () =>
    (
      await db<{ c: string | null }[]>`select p.content->'theme'->>'primaryColor' as c from funnel_steps s join pages p on p.id = s.page_id
        where s.funnel_id = ${funnel!.id} order by s.position`
    ).map((r) => r.c);
  const before = await colours();
  expect(before.length, "the template's section pages").toBeGreaterThanOrEqual(2);
  expect(before).not.toContain("#16a34a");

  await page.getByLabel("Message", { exact: true }).fill("Make the whole funnel green.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("Done. The whole funnel is green now.")).toBeVisible({ timeout: 60_000 });
  // Wait for this turn's version (v2) too, or "Undo this change" below would still be the first turn's (before the build).
  await expect(chat.getByRole("button", { name: "Undo this change" })).toHaveCount(2, { timeout: 30_000 });
  expect(await colours()).toEqual(before.map(() => "#16a34a"));
  await expect(chat.getByText("Changed the funnel's look")).toBeVisible();

  // Undo that message: every page of the funnel goes back to its colour before.
  page.once("dialog", (d) => d.accept());
  await chat.getByRole("button", { name: "Undo this change" }).last().click();
  await expect(page.getByText(/^Restored /)).toBeVisible();
  await expect.poll(colours).toEqual(before);
});
