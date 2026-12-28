import { expect, test, type Page } from "@playwright/test";
import { createClientAccount, db, gotoSettled, newWorkspace, oldInvite, signInAdded, unique, uniquePhone } from "./helpers";

// Agency sections (docs/HIERARCHY.md "Agency sections"): a custom agency role that opens only some sections of the
// agency menu. Its holder sees those in the sidebar, gets "You don't have access" on the others' addresses, and works
// in every client account; the owner keeps everything.
const sidebar = (page: Page) => page.locator("aside").first();
// Projects live in the Client Hub now (no sidebar item for anyone).
const SHOWN = ["Client accounts", "My board", "Client Hub", "Meta Ads"];
const HIDDEN = ["Projects", "Plans & features", "Templates", "Client delivery", "Prospecting", "Reports", "SaaS income", "Activity", "Team", "Roles", "Tickets", "Support access", "Help", "Agency settings", "Email sending", "AI settings", "AI spend", "Plan & usage"];

test("agency sections: a limited custom agency role sees only its sections and every client account", async ({ page, browser }) => {
  const { agencyId, subAccountId: clinic } = await newWorkspace(page, "Limited");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for a second client account
  const gym = await createClientAccount(page, agencyId, "Limited Gym");

  // The role: from Agency staff (My board, Projects, Client Hub), plus the Client accounts list and Meta Ads.
  await page.goto(`/agency/${agencyId}/roles`);
  await page.getByRole("button", { name: "New role" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("Name").fill("Agency staff (limited)");
  await dlg.getByLabel("Start from").selectOption({ label: "Agency staff (agency)" });
  await dlg.getByRole("button", { name: "Create role" }).click();
  await expect(page.getByText("Role created. Open it to change its permissions.")).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: "Agency staff (limited)" }).getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Agency staff (limited)" }) });
  await sheet.getByRole("button", { name: /^Agency sections/ }).click();
  for (const label of ["Client accounts list", "Meta Ads"]) await sheet.getByRole("checkbox", { name: label, exact: true }).check();
  const sections = () =>
    db<{ k: string }[]>`select rp.permission_key k from role_permissions rp join roles r on r.id = rp.role_id
      where r.agency_id = ${agencyId} and r.name = 'Agency staff (limited)' and rp.permission_key like 'agency_sections.%' order by 1`.then((r) => r.map((x) => x.k));
  await expect.poll(sections).toEqual(["agency_sections.board", "agency_sections.chat", "agency_sections.clients", "agency_sections.meta_ads", "agency_sections.projects"]);
  await page.keyboard.press("Escape");

  // Invite someone with it.
  const email = `${unique("mira")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Add user" }).click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByLabel("Role").selectOption({ label: "Agency staff (limited) (custom)" });
  await inv.getByRole("button", { name: "Add to team" }).click();
  await expect(inv).toBeHidden();
  // The team table names the role picked, not "Admin".
  await expect(page.getByRole("row").filter({ hasText: email }).getByText("Agency staff (limited)").first()).toBeVisible();

  // An older invitation still to be accepted names it too, in the list and on its own page.
  const [role] = await db<{ id: string }[]>`select id from roles where agency_id = ${agencyId} and name = 'Agency staff (limited)'`;
  const waiting = `${unique("waiting")}@e2e.test`;
  const link = await oldInvite(agencyId, waiting, { roleId: role!.id });
  await page.reload();
  const pending = page.getByRole("listitem").filter({ hasText: waiting });
  await expect(pending.getByText("Agency staff (limited)", { exact: true })).toBeVisible();
  await expect(pending.getByText("Admin", { exact: true })).toHaveCount(0);
  const ctx = await browser.newContext();
  const mira = await ctx.newPage();
  await page.goto(link);
  await expect(page.getByText("Agency staff (limited)", { exact: true })).toBeVisible();
  await expect(page.getByText("Admin", { exact: true })).toHaveCount(0);
  await signInAdded(mira, "Mira Shah", email);
  await mira.waitForURL(new RegExp(`/agency/${agencyId}`));
  await mira.waitForLoadState("networkidle");

  // Their sidebar: only the role's sections, and the Client accounts list lists both clients.
  await gotoSettled(mira, `/agency/${agencyId}`);
  for (const name of SHOWN) await expect(sidebar(mira).getByRole("link", { name, exact: true })).toBeVisible();
  for (const name of HIDDEN) await expect(sidebar(mira).getByRole("link", { name, exact: true })).toHaveCount(0);
  await expect(mira.getByText("Limited Gym").first()).toBeVisible();

  // A hidden section's address: the no-access page, not the page.
  for (const path of ["reports", "team", "features", "usage"]) {
    await gotoSettled(mira, `/agency/${agencyId}/${path}`);
    await expect(mira.getByRole("heading", { name: "You don't have access" })).toBeVisible();
  }
  await gotoSettled(mira, `/agency/${agencyId}/board`);
  await expect(mira.getByRole("heading", { name: "You don't have access" })).toHaveCount(0);

  // Every client account opens, labelled with their agency role (not "Client" or "Agency admin").
  for (const id of [clinic, gym]) {
    await gotoSettled(mira, `/s/${id}`);
    await expect(mira.getByRole("heading", { name: "Page not found" })).toHaveCount(0);
    await expect(mira.getByText(/ · Agency staff \(limited\)$/).first()).toBeVisible();
    await expect(mira.getByText(/ · Agency admin$/)).toHaveCount(0);
  }

  // The team page names their role; the owner still sees every section.
  await page.goto(`/agency/${agencyId}/team`);
  await expect(page.getByRole("row").filter({ hasText: email }).getByText("Agency staff (limited)", { exact: true })).toBeVisible();
  for (const name of [...SHOWN, "Reports", "Team", "Roles", "Plan & usage", "Agency settings"]) await expect(sidebar(page).getByRole("link", { name, exact: true })).toBeVisible();
  await ctx.close();
});
