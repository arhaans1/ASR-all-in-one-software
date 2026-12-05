import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("agency AI settings: provider keys (stored encrypted, removed only after confirming), each job's model, monthly caps and prices, with clear errors", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Aikeys");
  await page.goto(`/agency/${agencyId}/ai`);
  await expect(page.getByRole("heading", { name: "AI settings" })).toBeVisible();

  // A key: too short can't be saved; a real one is kept encrypted and shown by its last four characters.
  const anthropic = page.getByRole("listitem").filter({ has: page.getByLabel("Anthropic (Claude) key", { exact: true }) });
  await expect(anthropic.getByText("not set")).toBeVisible();
  await anthropic.getByLabel("Anthropic (Claude) key", { exact: true }).fill("sk-short");
  await expect(anthropic.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  const secret = "sk-ant-e2e-0123456789wxyz";
  await anthropic.getByLabel("Anthropic (Claude) key", { exact: true }).fill(secret);
  await anthropic.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Key saved.")).toBeVisible();
  await expect(anthropic.getByText("…wxyz")).toBeVisible();
  await expect(anthropic.getByLabel("Anthropic (Claude) key", { exact: true })).toHaveValue("");
  const [key] = await db`select encrypted_key, key_hint from agency_ai_keys where agency_id = ${agencyId} and provider = 'anthropic'`;
  expect(key!.key_hint).toBe("wxyz");
  expect(key!.encrypted_key).not.toContain("0123456789");

  // Removing it asks first: every client account's AI stops without it.
  let asked = "";
  page.once("dialog", (d) => ((asked = d.message()), d.dismiss()));
  await anthropic.getByRole("button", { name: "Remove Anthropic (Claude) key" }).click();
  await expect.poll(() => asked).toContain("AI jobs that use it stop");
  await expect(anthropic.getByText("…wxyz")).toBeVisible();
  expect(await db`select 1 from agency_ai_keys where agency_id = ${agencyId}`).toHaveLength(1);
  page.once("dialog", (d) => d.accept());
  await anthropic.getByRole("button", { name: "Remove Anthropic (Claude) key" }).click();
  await expect(page.getByText("Key removed.")).toBeVisible();
  await expect(anthropic.getByText("not set")).toBeVisible();
  expect(await db`select 1 from agency_ai_keys where agency_id = ${agencyId}`).toHaveLength(0);

  // Which model writes copy: a blank name is refused in plain words; a new one sticks.
  const copy = page.getByRole("listitem").filter({ has: page.getByLabel("Copy model", { exact: true }) });
  await expect(copy.getByText("(default: claude-sonnet-5-5)")).toBeVisible();
  await copy.getByLabel("Copy model", { exact: true }).fill(" ");
  await copy.getByRole("button", { name: "Save Copy model" }).click();
  await expect(page.getByText("Enter the model's name")).toBeVisible();
  await copy.getByLabel("Copy model", { exact: true }).fill("claude-haiku-5-5");
  await copy.getByRole("button", { name: "Save Copy model" }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  await expect.poll(async () => (await db`select model from agency_ai_routing where agency_id = ${agencyId} and job_type = 'copy'`)[0]?.model).toBe("claude-haiku-5-5");
  await page.reload();
  await expect(copy.getByLabel("Copy model", { exact: true })).toHaveValue("claude-haiku-5-5");
  await expect(copy.getByText(/default:/)).toHaveCount(0);

  // A monthly cap for the client account: below zero is refused; 25 is saved; empty means no cap.
  const cap = page.getByLabel("Cap for Aikeys Clinic", { exact: true });
  const saveCap = page.getByRole("button", { name: "Save cap for Aikeys Clinic" });
  await cap.fill("-5");
  await saveCap.click();
  await expect(page.getByText("The cap can't be below $0")).toBeVisible();
  await cap.fill("25");
  await saveCap.click();
  await expect.poll(async () => (await db`select monthly_cap_usd::text as c from ai_budgets where sub_account_id = ${subAccountId}`)[0]?.c).toMatch(/^25(\.0+)?$/);
  await page.reload();
  await expect(cap).toHaveValue("25");
  await cap.fill("");
  await saveCap.click();
  await expect.poll(async () => (await db`select monthly_cap_usd from ai_budgets where sub_account_id = ${subAccountId}`)[0]?.monthly_cap_usd ?? null).toBeNull();

  // A price of your own: a new version for this agency; a batch multiplier above 1 is refused.
  const sonnet = page.getByRole("row").filter({ hasText: "claude-sonnet-5-5" });
  await sonnet.getByLabel("claude-sonnet-5-5: batch multiplier", { exact: true }).fill("2");
  await sonnet.getByRole("button", { name: "Save price for claude-sonnet-5-5" }).click();
  await expect(page.getByText("The batch multiplier is between 0 and 1")).toBeVisible();
  await sonnet.getByLabel("claude-sonnet-5-5: batch multiplier", { exact: true }).fill("0.5");
  await sonnet.getByLabel("claude-sonnet-5-5: input per M tokens", { exact: true }).fill("2.5");
  await sonnet.getByRole("button", { name: "Save price for claude-sonnet-5-5" }).click();
  await expect(page.getByText("New price version saved.")).toBeVisible();
  await expect(sonnet.getByText(/· yours/)).toBeVisible();
  const [mine] = await db`select input_per_mtok::float as i, batch_multiplier::float as b from ai_price_book where agency_id = ${agencyId} and model = 'claude-sonnet-5-5'`;
  expect(mine).toMatchObject({ i: 2.5, b: 0.5 });

  // AI spend opens from here.
  await page.getByRole("main").getByRole("link", { name: "AI spend" }).click();
  await expect(page.getByRole("heading", { name: "AI spend" })).toBeVisible();
});
