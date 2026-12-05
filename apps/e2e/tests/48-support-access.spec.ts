import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique } from "./helpers";

test("support access: ASR's support staff see a client account only while the agency allows it, and not after it's revoked", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Support");

  // A person on ASR's support team.
  const staffName = `Priya ${unique("Support").slice(8)}`;
  const ctx = await browser.newContext();
  const staff = await ctx.newPage();
  const email = `${unique("priya")}@e2e.test`;
  await signUp(staff, staffName, email);
  const [me] = await db`select id from profiles where email = ${email}`;
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support')`;

  // No access yet.
  await staff.goto(`/s/${subAccountId}/contacts`);
  await expect(staff.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // The agency gives her one client account for a while.
  await page.goto(`/agency/${agencyId}/support`);
  await expect(page.getByText("No support access given")).toBeVisible();
  await page.getByRole("button", { name: "Give access" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Who").selectOption({ label: `${staffName} (support)` });
  await dialog.getByLabel("Where").selectOption({ label: "Only Support Clinic" });
  await dialog.getByLabel("Reason").fill("Fixing the webinar automation");
  await dialog.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText("Access given.")).toBeVisible();
  const grant = page.getByRole("listitem").filter({ hasText: staffName });
  await expect(grant).toContainText("Support Clinic");
  await expect(grant).toContainText("active");
  await expect(grant).toContainText("Fixing the webinar automation");

  // Now she can open it, but not the agency's settings.
  await staff.goto(`/s/${subAccountId}/contacts`);
  await expect(staff.getByRole("heading", { name: "Contacts" })).toBeVisible();
  await staff.goto(`/agency/${agencyId}/settings`);
  await expect(staff.getByText("You can't see this agency's data right now")).toBeVisible();

  // Revoked: gone at once.
  await grant.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("Access revoked.")).toBeVisible();
  await expect(grant).toContainText("revoked");
  await staff.goto(`/s/${subAccountId}/contacts`);
  await expect(staff.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await ctx.close();
});
