import { expect, test } from "@playwright/test";
import { db, signUp, createAgency, unique } from "./helpers";

// docs/ONBOARDING-REVAMP.md §1: a new client account gets a funnel type, not a project; the team launches the project
// (named after the type, with its tasks) and can change the type later, rebuilding the board but keeping onboarding.
test("funnel type first: pick it for a new client, launch the project from it, change it later", async ({ page }) => {
  const email = `${unique("Funnel")}@e2e.test`;
  await signUp(page, "Funnel Owner", email);
  const agencyId = await createAgency(page, `Funnel Agency ${email.slice(7, 13)}`);

  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Yash Coaching");
  await dialog.getByLabel(/Funnel type/).selectOption({ label: "Free webinar" });
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}\/projects/);
  const sub = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // No project yet, only the funnel type.
  expect(await db`select id from projects where sub_account_id = ${sub}`).toHaveLength(0);
  const [account] = await db<{ funnel_type: string }[]>`select funnel_type from sub_accounts where id = ${sub}`;
  expect(account!.funnel_type).toBe("free_webinar");

  const card = page.getByTestId("funnel-launch");
  await expect(card.getByLabel("Funnel type")).toHaveValue("free_webinar");
  await card.getByRole("button", { name: "Launch Free Webinar Funnel" }).click();
  await page.waitForURL(/projects\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Free Webinar Funnel" })).toBeVisible();
  const [project] = await db<{ id: string; name: string; status: string; funnel_type: string }[]>`select id, name, status, funnel_type from projects where sub_account_id = ${sub}`;
  expect(project).toMatchObject({ name: "Free Webinar Funnel", status: "onboarding", funnel_type: "free_webinar" });
  const onboarding = await db<{ task_key: string }[]>`select t.task_key from project_tasks t join project_phases p on p.id = t.phase_id
    where t.project_id = ${project!.id} and t.is_onboarding order by t.position`;
  expect(onboarding.map((t) => t.task_key)).toEqual(["fill_worksheet", "upload_logo", "upload_images", "upload_testimonials", "meta_access", "payment_gateway", "domain_access"]);

  // Changing the type and rebuilding renames the project and swaps its tasks.
  await page.goto(`/s/${sub}/projects`);
  await expect(card.getByRole("button", { name: /Launch/ })).toHaveCount(0);
  await card.getByLabel("Funnel type").selectOption("lead_magnet");
  await card.getByLabel(/Also rebuild/).check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Funnel type saved and the project rebuilt.")).toBeVisible();
  const [after] = await db<{ name: string; funnel_type: string }[]>`select name, funnel_type from projects where id = ${project!.id}`;
  expect(after).toMatchObject({ name: "Lead Magnet Funnel", funnel_type: "lead_magnet" });
  const phases = await db<{ name: string }[]>`select name from project_phases where project_id = ${project!.id} order by position`;
  expect(phases.map((p) => p.name)).toContain("Lead Magnet Creation");
  expect(phases[0]!.name).toBe("Client Onboarding");
});
