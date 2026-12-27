import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("roles: a client account's own role that sees only assigned records; an invite with it; deleting it moves its people", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Roles");
  const u = unique("rl");
  const csv = ["Name,Email", `Asha Rao,asha.${u}@gmail.com`, `Ravi Kumar,ravi.${u}@gmail.com`, ""].join("\r\n");
  await page.goto(`/s/${subAccountId}/contacts/import`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("CSV file").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: /^Import 2 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  // Team → Roles: "Front desk", from Team member, only records assigned to them.
  await page.goto(`/s/${subAccountId}/team/roles`);
  await expect(page.getByText("No roles yet.")).toBeVisible();
  await page.getByRole("button", { name: "New role" }).click();
  const nr = page.getByRole("dialog");
  await nr.getByLabel("Name").fill("Front desk");
  await nr.getByLabel("Records they see").selectOption("assigned");
  await nr.getByRole("button", { name: "Create role" }).click();
  await expect(page.getByText("Role created. Choose its permissions.")).toBeVisible();
  const sheet = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Front desk" }) });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  const row = page.getByRole("listitem").filter({ hasText: "Front desk" });
  await expect(row).toContainText("Assigned records");
  await expect(row).toContainText("0 people here");

  // Invite Meena with it: the invite takes the role's records setting.
  const email = `${unique("meena")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByLabel("Role").selectOption({ label: "Front desk" });
  await expect(inv.getByLabel("Records they see")).toHaveValue("assigned");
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

  // The owner gives her Asha.
  const [asha] = await db`select id from contacts where email = ${`asha.${u}@gmail.com`}`;
  await page.goto(`/s/${subAccountId}/contacts/${asha!.id}`);
  await page.getByLabel("Owner").selectOption({ label: "Meena Pillai" });
  await expect(page.getByText("Owner updated.")).toBeVisible();

  // Meena sees Asha, not Ravi.
  await meena.goto(`/s/${subAccountId}/contacts`);
  await expect(meena.getByRole("link", { name: "Asha Rao" })).toBeVisible();
  await expect(meena.getByRole("link", { name: "Ravi Kumar" })).toHaveCount(0);
  const [ravi] = await db`select id from contacts where email = ${`ravi.${u}@gmail.com`}`;
  await meena.goto(`/s/${subAccountId}/contacts/${ravi!.id}`);
  await expect(meena.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // Deleting the role asks where Meena goes.
  await page.goto(`/s/${subAccountId}/team/roles`);
  await expect(row).toContainText("1 person here");
  await row.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Delete role" }).click();
  const del = page.getByRole("dialog").filter({ hasText: "Pick the role they move to." });
  await expect(del).toContainText("1 person here has this role.");
  await del.getByLabel("Move them to").selectOption({ label: "Team member" });
  await del.getByRole("button", { name: "Delete role" }).click();
  await expect(page.getByText("Role deleted.")).toBeVisible();
  await expect(page.getByText("No roles yet.")).toBeVisible();
  // Still on the team, as a Team member.
  await page.goto(`/s/${subAccountId}/team`);
  const member = page.getByRole("listitem").filter({ hasText: email });
  await expect(member).toContainText("Team member");
  await expect(member).toContainText("Assigned records only");
  await ctx.close();
});
