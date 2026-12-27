import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

// docs/ONBOARDING-REVAMP.md §9: each agency sets its clients' onboarding steps (Client delivery) and its Meta access
// instructions (Agency settings). A launched project gets the steps; the client ticks the agency's own steps; only
// required ones keep the Project overview locked.
test("onboarding steps per agency: edit the checklist, Meta instructions, the client ticks a custom step", async ({ page, browser }) => {
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Steps");

  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByText("Built-in steps: your first save makes them your own")).toBeVisible();
  await expect(page.getByTestId(/^onboarding-step-/)).toHaveCount(7);

  // No domain step; Meta optional; a custom "Sign the contract" step with help.
  await page.getByRole("button", { name: "Remove Share your domain login or DNS access" }).click();
  await page.getByLabel("Give us Meta Ads access is required").uncheck();
  await page.getByLabel("Add a step").selectOption("custom");
  const added = page.getByTestId("onboarding-step-6");
  await added.getByLabel("Step name").fill("Sign the contract");
  await added.getByLabel("Help for Sign the contract").fill("We email it to you.");
  await page.getByRole("button", { name: "Save steps" }).click();
  await expect(page.getByText("Onboarding steps saved.")).toBeVisible();
  const [row] = await db<{ steps: { key: string; required: boolean }[] }[]>`select onboarding_steps as steps from agency_delivery where agency_id = ${agencyId}`;
  expect(row!.steps.map((s) => s.key)).toEqual(["fill_worksheet", "upload_logo", "upload_images", "upload_testimonials", "meta_access", "payment_gateway", "step_sign_the_contract"]);
  expect(row!.steps.find((s) => s.key === "meta_access")!.required).toBe(false);

  // Meta access instructions in Agency settings.
  await page.goto(`/agency/${agencyId}/settings`);
  await page.getByLabel(/Meta access instructions/).fill("Give access to both your Page and your Instagram account.");
  await page.locator("form", { has: page.getByLabel(/Meta access instructions/) }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();

  // A project launched now gets the agency's steps as its Client Onboarding phase. The account's first project was made
  // with it, before the steps changed; remove it so saving a funnel type launches a fresh one.
  await db`delete from projects where sub_account_id = ${sub}`;
  await page.goto(`/s/${sub}/dashboard/project`);
  const card = page.getByTestId("funnel-launch");
  await card.getByLabel("Funnel type").selectOption("lead_magnet");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Funnel type saved and its project launched.")).toBeVisible();
  const tasks = await db<{ task_key: string; is_onboarding: boolean }[]>`select t.task_key, t.is_onboarding from project_tasks t join project_phases p on p.id = t.phase_id
    where p.sub_account_id = ${sub} and p.name = 'Client Onboarding' order by t.position`;
  expect(tasks.map((t) => [t.task_key, t.is_onboarding])).toEqual([
    ["fill_worksheet", true],
    ["upload_logo", true],
    ["upload_images", true],
    ["upload_testimonials", true],
    ["meta_access", false],
    ["payment_gateway", true],
    ["step_sign_the_contract", true],
  ]);

  // The client joins with "Onboarding" only.
  const email = `${unique("steps")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Onboarding", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Asha Rao", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  // The locked overview lists the agency's steps; Meta is optional; the client ticks the contract step.
  await client.goto(`/s/${sub}/dashboard/project`);
  const locked = client.getByTestId("project-locked");
  await expect(locked.getByRole("listitem")).toHaveCount(7);
  await expect(locked.getByText("Share your domain login or DNS access")).toHaveCount(0);
  await expect(locked.getByRole("link", { name: /Give us Meta Ads access.*\(optional\)/ })).toBeVisible();
  const contract = client.getByTestId("step-step_sign_the_contract");
  await expect(contract).toContainText("We email it to you.");
  await contract.getByRole("button", { name: "Mark done" }).click();
  await expect(contract.getByRole("button", { name: "Undo" })).toBeVisible();
  expect((await db<{ done: boolean }[]>`select done from project_tasks where sub_account_id = ${sub} and task_key = 'step_sign_the_contract'`)[0]!.done).toBe(true);

  // The Meta step of the onboarding form shows the agency's instructions.
  await client.goto(`/s/${sub}/dashboard/onboarding?step=meta`);
  await expect(client.getByTestId("meta-instructions")).toHaveText("Give access to both your Page and your Instagram account.");
  await ctx.close();
});
