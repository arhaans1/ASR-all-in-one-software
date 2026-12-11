import { expect, test } from "@playwright/test";
import { createClientAccount, db, newWorkspace, signUp, unique, gotoSettled } from "./helpers";

test("agency team: invite an admin, limit them to chosen client accounts, make them an owner, keep at least one owner, and remove them", async ({ page, browser }) => {
  const { agencyId, subAccountId: clinic } = await newWorkspace(page, "Crew");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for a second client account
  const gym = await createClientAccount(page, agencyId, "Crew Gym");

  // Invite an admin and let them join.
  const email = `${unique("ravi")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Invite" }).click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const ravi = await ctx.newPage();
  await signUp(ravi, "Ravi Menon", email);
  await ravi.goto(new URL((await linkIn())!).pathname);
  await ravi.getByRole("button", { name: "Accept invitation" }).click();
  await ravi.waitForURL(new RegExp(`/agency/${agencyId}`));
  await ravi.waitForLoadState("networkidle"); // the agency page settles first, or the next goto can be cut short
  for (const id of [clinic, gym]) {
    await gotoSettled(ravi, `/s/${id}`);
    await expect(ravi.getByRole("heading", { name: "Page not found" })).toHaveCount(0);
  }
  await expect(ravi.getByRole("button", { name: "Invite" })).toHaveCount(0); // admins don't manage the team

  // Only the clinic, as agency staff: the gym closes to them.
  await page.reload();
  const row = page.getByRole("row").filter({ hasText: "Ravi Menon" });
  await row.getByRole("button", { name: "Client accounts" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Only the accounts I choose").check();
  await sheet.getByLabel("Role in Crew Clinic").selectOption({ label: "Agency staff" });
  await expect(sheet.getByLabel("Role in Crew Gym")).toHaveValue("");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Access saved.")).toBeVisible();
  await expect(row.getByText("1 assigned")).toBeVisible();
  await ravi.goto(`/s/${gym}`);
  await expect(ravi.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await ravi.goto(`/s/${clinic}`);
  await expect(ravi.getByRole("heading", { name: "Page not found" })).toHaveCount(0);

  // The only owner can't step down or leave.
  const me = page.getByRole("row").filter({ hasText: "(you)" });
  await me.getByRole("button", { name: /^Change role for/ }).click();
  await page.getByRole("dialog").getByLabel("Role").selectOption("staff");
  await page.getByRole("dialog").getByRole("button", { name: "Change role" }).click();
  await expect(page.getByText("An agency must keep at least one owner.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(me.getByText("Owner", { exact: true })).toBeVisible();

  // Make Ravi an owner: they can now invite.
  await row.getByRole("button", { name: /^Change role for/ }).click();
  await page.getByRole("dialog").getByLabel("Role").selectOption("owner");
  await page.getByRole("dialog").getByRole("button", { name: "Change role" }).click();
  await expect.poll(async () => (await db`select m.role from agency_members m join profiles p on p.id = m.user_id where m.agency_id = ${agencyId} and p.email = ${email}`)[0]?.role).toBe("owner");
  await ravi.goto(`/agency/${agencyId}/team`);
  await expect(ravi.getByRole("button", { name: "Invite" })).toBeVisible();

  // Remove them: asked first, then they lose the agency.
  await page.reload();
  await row.getByRole("button", { name: "Remove" }).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm.getByText(/Remove Ravi Menon from/)).toBeVisible();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Removed from the agency.")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Ravi Menon" })).toHaveCount(0);
  await ravi.goto(`/agency/${agencyId}`);
  await expect(ravi.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await ravi.goto(`/s/${clinic}`);
  await expect(ravi.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await ctx.close();
});
