import { expect, test, type Locator } from "@playwright/test";
import { AUTH_URL } from "../servers/env";
import { db, eventually, newWorkspace, sentTo, signUp, unique, uniquePhone } from "./helpers";

/** The copyable link an action shows after it runs. */
async function linkIn(scope: Locator, pattern: RegExp) {
  const read = async () => (await scope.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => pattern.test(t)) ?? null;
  await expect.poll(read).not.toBeNull();
  return (await read())!;
}

test("agency team: owners rename people, the only owner can't be demoted or removed, pending invites resend and cancel; people change their own sign-in email", async ({ page, browser }) => {
  const { agencyId, email: myEmail } = await newWorkspace(page, "Crew");
  await page.goto(`/agency/${agencyId}/team`);
  const me = page.getByRole("row").filter({ hasText: "(you)" });
  await expect(me.getByText("The only owner")).toBeVisible();
  await expect(me.getByRole("button", { name: /^Change role for/ })).toHaveCount(0);

  // Invite someone who joins, and someone who doesn't yet.
  const mateEmail = `${unique("mate")}@e2e.test`;
  await page.getByRole("button", { name: "Invite" }).click();
  let inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(mateEmail);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const mateLink = await linkIn(inv, /\/invite\/[\w-]{20,}/);
  await page.keyboard.press("Escape");
  const ctx = await browser.newContext();
  const mate = await ctx.newPage();
  await signUp(mate, "Mira Shah", mateEmail);
  await mate.goto(new URL(mateLink).pathname);
  await mate.getByRole("button", { name: "Accept invitation" }).click();
  await mate.waitForURL(new RegExp(`/agency/${agencyId}`));
  await ctx.close();

  const waitingEmail = `${unique("later")}@e2e.test`;
  await page.reload();
  await page.getByRole("button", { name: "Invite" }).click();
  inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(waitingEmail);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  await linkIn(inv, /\/invite\/[\w-]{20,}/);
  await page.keyboard.press("Escape");

  // Pending: resend (emailed again), then cancel.
  await page.reload();
  const pending = page.getByRole("listitem").filter({ hasText: waitingEmail });
  const before = (await sentTo("resend")).length;
  await pending.getByRole("button", { name: "Resend" }).click();
  await eventually(async () => (await sentTo("resend")).slice(before).find((r) => JSON.stringify(r.body).includes(waitingEmail)), "the invitation sent again");
  await pending.getByRole("button", { name: "Cancel invite" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel invite" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: waitingEmail })).toHaveCount(0);

  // Rename the new member.
  const row = page.getByRole("row").filter({ hasText: mateEmail.toLowerCase() });
  await row.getByRole("button", { name: "Rename Mira Shah" }).click();
  const rename = page.getByRole("dialog");
  await expect(rename.getByText("Only they can change their sign-in email")).toBeVisible();
  await rename.getByLabel("Name").fill("Mira S. Rao");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(row.getByText("Mira S. Rao")).toBeVisible();
  await expect.poll(async () => (await db`select full_name from profiles where email = ${mateEmail.toLowerCase()}`)[0]?.full_name).toBe("Mira S. Rao");

  // A second owner: now I can step down, but not remove myself.
  await row.getByRole("button", { name: /^Change role for/ }).click();
  await page.getByRole("dialog").getByLabel("Role").selectOption("owner");
  await page.getByRole("dialog").getByRole("button", { name: "Change role" }).click();
  await expect.poll(async () => (await db`select m.role from agency_members m join profiles p on p.id = m.user_id where m.agency_id = ${agencyId} and p.email = ${mateEmail.toLowerCase()}`)[0]?.role).toBe("owner");
  await page.reload();
  await expect(me.getByRole("button", { name: /^Change role for/ })).toBeVisible();
  await expect(me.getByRole("button", { name: "Remove" })).toHaveCount(0);

  // Remove them.
  await row.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Removed from the agency.")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: mateEmail.toLowerCase() })).toHaveCount(0);
  await expect(me.getByText("The only owner")).toBeVisible();

  // My own sign-in email: confirmed by a link sent to the new address, then on my profile everywhere.
  const newEmail = `${unique("moved")}@e2e.test`;
  await page.goto("/account/security");
  const card = page.getByTestId("email-card");
  await expect(card).toContainText(`You sign in with ${myEmail}`, { ignoreCase: true });
  await card.getByRole("button", { name: "Change email" }).click();
  await card.getByLabel("New email").fill(newEmail);
  await card.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(card.getByTestId("email-pending")).toContainText(`Confirmation sent to ${newEmail}`);
  await page.reload();
  await expect(card.getByText("Waiting to confirm")).toBeVisible();
  expect((await db`select email from profiles where email = ${myEmail.toLowerCase()}`).length).toBe(1); // nothing changed yet
  const link = await eventually(async () => {
    const res = await fetch(`${AUTH_URL}/auth/v1/__last_link?email=${encodeURIComponent(newEmail)}`);
    return ((await res.json()) as { link: string | null }).link;
  }, "the confirmation link");
  await page.goto(link);
  await page.waitForURL(/\/account\/security/);
  await expect(card).toContainText(`You sign in with ${newEmail}`, { ignoreCase: true });
  await expect.poll(async () => (await db`select 1 from profiles where email = ${newEmail}`).length).toBe(1);
});

test("super admins: list, add someone with an account, invite someone new who accepts, resend and cancel, remove; hidden from everyone else", async ({ page, browser }) => {
  const { email } = await newWorkspace(page, "Root");
  const [meRow] = await db`select id from profiles where email = lower(${email})`;
  await db`insert into platform_admins (user_id, role) values (${meRow!.id}, 'owner')`;

  // Someone with a team account already, who isn't a super admin.
  const helperEmail = `${unique("helper")}@e2e.test`;
  const helperCtx = await browser.newContext();
  const helper = await helperCtx.newPage();
  await signUp(helper, "Hari Admin", helperEmail);
  await helper.goto("/admin/super-admins");
  await expect(helper.getByRole("heading", { name: "Page not found" })).toBeVisible();

  await page.goto("/admin");
  await page.getByRole("link", { name: "Super admins", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Super admins" })).toBeVisible();
  await expect(page.getByTestId("super-admin-row").filter({ hasText: email.toLowerCase() }).getByText("You")).toBeVisible();

  // Add with an account: straight in.
  const add = page.getByRole("main").locator("form").filter({ has: page.getByRole("button", { name: "Add", exact: true }) });
  await add.getByLabel("Email").fill(helperEmail);
  await add.getByLabel("Phone number").fill(uniquePhone());
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByTestId("super-admin-row").filter({ hasText: helperEmail.toLowerCase() })).toBeVisible();
  await helper.goto("/admin/super-admins");
  await expect(helper.getByRole("heading", { name: "Super admins" })).toBeVisible();

  // Add without an account: an emailed invitation, with the link to copy.
  const newEmail = `${unique("fresh")}@e2e.test`;
  const before = (await sentTo("resend")).length;
  await add.getByLabel("Email").fill(newEmail);
  await add.getByLabel("Phone number").fill(uniquePhone());
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(`the invitation was emailed to ${newEmail}`)).toBeVisible();
  const firstLink = await linkIn(page.getByRole("main"), /\/admin\/join\/[\w-]{20,}/);
  await eventually(async () => (await sentTo("resend")).slice(before).find((r) => JSON.stringify(r.body).includes(newEmail)), "the super admin invitation");
  await page.reload();
  const invite = page.getByTestId("super-admin-invite").filter({ hasText: newEmail });
  await expect(invite).toBeVisible();

  // Resend: a new link; the old one stops working.
  await invite.getByRole("button", { name: "Resend" }).click();
  await expect(page.getByText(`Sent again to ${newEmail}`)).toBeVisible();
  const link = await linkIn(invite, /\/admin\/join\/[\w-]{20,}/);
  expect(link).not.toBe(firstLink);

  // They sign up with that email and accept.
  const freshCtx = await browser.newContext();
  const fresh = await freshCtx.newPage();
  await fresh.goto(new URL(link).pathname);
  // Signed out, the invitation's /login: its own email, locked.
  await expect(fresh.getByRole("heading", { name: "Accept your invitation" })).toBeVisible();
  await expect(fresh.getByLabel("Email ID")).toHaveValue(newEmail.toLowerCase());
  await signUp(fresh, "Farah New", newEmail);
  await fresh.goto(new URL(firstLink).pathname);
  await expect(fresh.getByRole("heading", { name: "Invitation not found" })).toBeVisible();
  await fresh.goto(new URL(link).pathname);
  await fresh.getByRole("button", { name: "Accept invitation" }).click();
  await fresh.waitForURL(/\/admin$/);
  await expect(fresh.getByRole("heading", { name: "All agencies" })).toBeVisible();
  await expect.poll(async () => (await db`select a.role from platform_admins a join profiles p on p.id = a.user_id where p.email = ${newEmail}`)[0]?.role).toBe("owner");
  await freshCtx.close();

  // Another invite, cancelled.
  const nopeEmail = `${unique("nope")}@e2e.test`;
  await page.goto("/admin/super-admins");
  await add.getByLabel("Email").fill(nopeEmail);
  await add.getByLabel("Phone number").fill(uniquePhone());
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(`the invitation was emailed to ${nopeEmail}`)).toBeVisible();
  await page.reload();
  await page.getByTestId("super-admin-invite").filter({ hasText: nopeEmail }).getByRole("button", { name: "Cancel invite" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel invite" }).click();
  await expect(page.getByTestId("super-admin-invite").filter({ hasText: nopeEmail })).toHaveCount(0);

  // Remove the helper: the panel closes to them; their agency life is untouched.
  await page.getByTestId("super-admin-row").filter({ hasText: helperEmail.toLowerCase() }).getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("super-admin-row").filter({ hasText: helperEmail.toLowerCase() })).toHaveCount(0);
  await helper.goto("/admin/super-admins");
  await expect(helper.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await helperCtx.close();
});
