import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Build with AI": the dialog, the AI key check, and the draft's "Built with AI" note.
test("automations: Build with AI asks for the AI key; a built draft shows the note", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "WorkflowAi");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "Build with AI" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("What should it do?").fill("When someone fills in the consultation form, send a WhatsApp welcome and an email the next day.");
  await dialog.getByRole("button", { name: "Build it" }).click();
  await expect(dialog.getByText("Add your AI key first")).toBeVisible();
  const [n] = await db`select count(*)::int as n from workflows where sub_account_id = ${subAccountId}`;
  expect(n!.n).toBe(0);

  // What the action opens after building: the draft with the AI's summary.
  const [wf] = await db`insert into workflows (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Consultation follow-up') returning id`;
  await page.goto(`/s/${subAccountId}/automations/${wf!.id}?ai=${encodeURIComponent("Welcomes new leads on WhatsApp.")}`);
  const note = page.locator("[data-ai-built]");
  await expect(note.getByText("Built with AI as a draft")).toBeVisible();
  await expect(note.getByText("Welcomes new leads on WhatsApp.")).toBeVisible();
});
