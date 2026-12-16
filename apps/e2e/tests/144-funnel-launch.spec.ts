import { expect, test } from "@playwright/test";
import { db, signUp, createAgency, unique } from "./helpers";

// docs/ONBOARDING-REVAMP.md "Project on creation": a new managed client account gets its funnel type and its project at once
// (named after the type, with its tasks, managed by whoever created it); the team can change the type later, rebuilding
// the board but keeping onboarding.
test("funnel type first: a new client's project starts from its type, and the type can change later", async ({ page }) => {
  const email = `${unique("Funnel")}@e2e.test`;
  await signUp(page, "Funnel Owner", email);
  const agencyId = await createAgency(page, `Funnel Agency ${email.slice(7, 13)}`);

  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Yash Coaching");
  await expect(dialog.getByLabel(/Funnel type/)).toHaveValue("free_webinar"); // the first type is picked for you
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}\/dashboard\/project\?project=[0-9a-f-]{36}/);
  const sub = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByRole("heading", { name: /^Free Webinar Funnel/ })).toBeVisible();

  const [account] = await db<{ funnel_type: string }[]>`select funnel_type from sub_accounts where id = ${sub}`;
  expect(account!.funnel_type).toBe("free_webinar");
  const [project] = await db<{ id: string; name: string; status: string; funnel_type: string; operator: string }[]>`select p.id, p.name, p.status, p.funnel_type, u.email as operator
    from projects p join profiles u on u.id = p.operator_id where p.sub_account_id = ${sub}`;
  expect(project).toMatchObject({ name: "Free Webinar Funnel", status: "onboarding", funnel_type: "free_webinar", operator: email.toLowerCase() });
  const onboarding = await db<{ task_key: string }[]>`select t.task_key from project_tasks t join project_phases p on p.id = t.phase_id
    where t.project_id = ${project!.id} and t.is_onboarding order by t.position`;
  expect(onboarding.map((t) => t.task_key)).toEqual(["fill_worksheet", "upload_logo", "upload_images", "upload_testimonials", "meta_access", "payment_gateway", "domain_access"]);

  const card = page.getByTestId("funnel-launch");
  // Changing the type and rebuilding renames the project and swaps its tasks.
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
