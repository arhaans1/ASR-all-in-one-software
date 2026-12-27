import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("teams: someone limited to team records sees their teammates' contacts once they share a team, and not after it's deleted", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Teams");
  const u = unique("tm");
  const csv = ["Name,Email", `Asha Rao,asha.${u}@gmail.com`, `Ravi Kumar,ravi.${u}@gmail.com`, ""].join("\r\n");
  await page.goto(`/s/${subAccountId}/contacts/import`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("CSV file").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: /^Import 2 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  // Invite Meena: a team member who sees only team records.
  const email = `${unique("meena")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await expect(page.getByText("No teams yet.")).toBeVisible();
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByLabel("Records they see").selectOption("team");
  await inv.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const meena = await ctx.newPage();
  await signUp(meena, "Meena Pillai", email);
  await meena.goto(new URL((await linkIn())!).pathname);
  await meena.getByRole("button", { name: "Accept invitation" }).click();
  await meena.waitForURL(new RegExp(`/s/${subAccountId}`));

  // Imported contacts belong to the owner (Asha); Ravi is given to nobody.
  const [ravi] = await db`select id from contacts where email = ${`ravi.${u}@gmail.com`}`;
  await page.goto(`/s/${subAccountId}/contacts/${ravi!.id}`);
  await page.getByLabel("Owner").selectOption({ label: "No owner" });
  await expect(page.getByText("Owner updated.")).toBeVisible();

  // No team yet: Meena sees neither.
  await meena.goto(`/s/${subAccountId}/contacts`);
  await expect(meena.getByRole("link", { name: "Asha Rao" })).toHaveCount(0);
  await expect(meena.getByRole("link", { name: "Ravi Kumar" })).toHaveCount(0);

  // The owner puts themselves and Meena on "Sales".
  await page.goto(`/s/${subAccountId}/team`);
  await expect(page.getByText("1 person is limited to team records.")).toBeVisible();
  await page.getByRole("button", { name: "New team" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("Name").fill("Sales");
  await dlg.getByRole("checkbox", { name: "Teams Owner" }).check();
  await dlg.getByRole("checkbox", { name: "Meena Pillai" }).check();
  await dlg.getByRole("button", { name: "Add team" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Sales" });
  await expect(row).toContainText("Meena Pillai");
  await expect(row).toContainText("Teams Owner");

  // Now Meena sees Asha (her teammate's), still not Ravi.
  await meena.goto(`/s/${subAccountId}/contacts`);
  await expect(meena.getByRole("link", { name: "Asha Rao" })).toBeVisible();
  await expect(meena.getByRole("link", { name: "Ravi Kumar" })).toHaveCount(0);

  // Deleting the team takes Asha away again; Meena keeps her access to the account.
  await row.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete team" }).click();
  await expect(page.getByText("No teams yet.")).toBeVisible();
  await meena.goto(`/s/${subAccountId}/contacts`);
  await expect(meena.getByRole("heading", { name: "Contacts" }).first()).toBeVisible();
  await expect(meena.getByRole("link", { name: "Asha Rao" })).toHaveCount(0);
  await ctx.close();
});
