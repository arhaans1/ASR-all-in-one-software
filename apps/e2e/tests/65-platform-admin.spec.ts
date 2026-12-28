import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique, uniquePhone } from "./helpers";

test("Platform owner: create an agency with its owner's invite, change its plan and name, open it (a logged 4-hour visit) and end the visit, open one client account, delete and restore, ASR's GST details", async ({ page, browser }) => {
  const { email } = await newWorkspace(page, "Owner");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'owner')`;

  // Another business's agency with a client account (the owner isn't a member of it).
  const otherCtx = await browser.newContext();
  const other = await otherCtx.newPage();
  const { agencyId: theirAgency, subAccountId: theirClient } = await newWorkspace(other, "Theirs");
  await otherCtx.close();
  const [{ name: theirName }] = (await db`select name from agencies where id = ${theirAgency}`) as unknown as [{ name: string }];

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "All agencies" })).toBeVisible();

  // A new agency with its owner on it at once, and the welcome email.
  const agencyName = `Bright Studio ${unique("b").slice(-6)}`;
  const ownerEmail = `${unique("bright")}@e2e.test`;
  const before = (await sentTo("resend")).length;
  await page.getByRole("button", { name: "New agency", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Agency name").fill(agencyName);
  await dialog.getByLabel("Owner's name").fill("Bina Bright");
  await dialog.getByLabel("Owner's email").fill(ownerEmail);
  await dialog.getByLabel("Owner's phone").fill("98765 4321"); // not a full number: refused, nothing made
  await dialog.getByRole("button", { name: "Create agency" }).click();
  await expect(dialog.getByText("Enter a 10-digit Indian mobile number").first()).toBeVisible();
  expect(await db`select 1 from agencies where name = ${agencyName}`).toHaveLength(0);
  const ownerPhone = uniquePhone();
  await dialog.getByLabel("Owner's phone").fill(ownerPhone);
  await dialog.getByRole("button", { name: "Create agency" }).click();
  await expect(dialog).toBeHidden();
  await eventually(async () => (await sentTo("resend")).slice(before).find((r) => JSON.stringify(r.body).includes(ownerEmail) && JSON.stringify(r.body).includes("account is ready")), "the owner's welcome email");
  const [{ id: newAgency }] = (await db`select id from agencies where name = ${agencyName}`) as unknown as [{ id: string }];
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: agencyName, exact: true }) });
  await expect(row).toBeVisible();
  await expect(row.getByText("Owner not joined yet")).toHaveCount(0);
  expect((await db`select m.role, p.full_name, lp.phone from agency_members m join profiles p on p.id = m.user_id join login_phones lp on lp.user_id = p.id where m.agency_id = ${newAgency}`).map((r) => ({ ...r }))).toEqual([{ role: "owner", full_name: "Bina Bright", phone: ownerPhone }]);

  // Its plan and name.
  await row.getByRole("button", { name: `Change plan for ${agencyName}` }).click();
  await page.getByRole("dialog").getByLabel("Plan").selectOption("starter");
  await page.getByRole("dialog").getByRole("button", { name: "Change plan" }).click();
  await expect.poll(async () => (await db`select plan from agencies where id = ${newAgency}`)[0]!.plan).toBe("starter");
  await row.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("dialog").getByLabel("Agency name").fill(`${agencyName} Co`);
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select name from agencies where id = ${newAgency}`)[0]!.name).toBe(`${agencyName} Co`);

  // Open the other agency: a 4-hour visit, listed with its end time, logged in that agency's activity.
  const theirRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: theirName, exact: true }) });
  await theirRow.getByRole("button", { name: "Open" }).click();
  await page.waitForURL(new RegExp(`/agency/${theirAgency}`));
  await page.goto("/admin");
  const visit = page.getByRole("listitem").filter({ hasText: `${theirName} (whole agency)` });
  await expect(visit.getByText("Owner visit")).toBeVisible();
  // The end time, in India time, about 4 hours from now (not just a date).
  const ist = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const ends = [-1, 0, 1].map((m) => `until ${ist.format(new Date(Date.now() + 4 * 3600_000 + m * 60_000))}`);
  await expect(visit.getByText(new RegExp(ends.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")))).toBeVisible();
  await expect(theirRow.getByRole("button", { name: "Open" })).toHaveCount(0);
  expect(await db`select 1 from support_grants where agency_id = ${theirAgency} and kind = 'owner_visit' and revoked_at is null`).toHaveLength(1);
  await visit.getByRole("button", { name: "End visit" }).click();
  await expect(page.getByText("No open visits right now.")).toBeVisible();
  await expect(theirRow.getByRole("button", { name: "Open" })).toBeVisible();

  // Open just one of its client accounts from the agency's page.
  await theirRow.getByRole("link", { name: "1", exact: true }).click();
  await expect(page.getByRole("heading", { name: theirName })).toBeVisible();
  await page.getByRole("row").filter({ hasText: "Theirs Clinic" }).getByRole("button", { name: "Open" }).click();
  await page.waitForURL(new RegExp(`/s/${theirClient}`));
  await page.goto("/admin");
  await expect(page.getByRole("listitem").filter({ hasText: `${theirName} · Theirs Clinic` }).getByText("Owner visit")).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: `${theirName} · Theirs Clinic` }).getByRole("button", { name: "End visit" }).click();
  await expect(page.getByText("No open visits right now.")).toBeVisible();

  // Delete (type the name) and restore.
  const renamed = page.getByRole("row").filter({ has: page.getByRole("link", { name: `${agencyName} Co`, exact: true }) });
  await renamed.getByRole("button", { name: "Delete" }).click();
  const del = page.getByRole("dialog");
  await del.getByLabel(`Type “${agencyName} Co” to confirm`).fill("wrong name");
  await del.getByRole("button", { name: "Delete agency" }).click();
  await expect(del.getByRole("alert")).toBeVisible();
  await del.getByLabel(`Type “${agencyName} Co” to confirm`).fill(`${agencyName} Co`);
  await del.getByRole("button", { name: "Delete agency" }).click();
  const deleted = page.getByRole("listitem").filter({ hasText: `${agencyName} Co` });
  await expect(deleted.getByText(/Deleted .* · removed for good on/)).toBeVisible();
  await deleted.getByRole("button", { name: "Restore" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
  await expect(renamed).toBeVisible();
  expect((await db`select deleted_at from agencies where id = ${newAgency}`)[0]!.deleted_at).toBeNull();

  // ASR's own GST details for invoices to agencies; platform revenue opens.
  await page.goto("/admin/gst");
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("ASR Media Pro Private Limited");
  await page.getByLabel("Registered address").fill("1 Residency Road, Bengaluru 560025");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select gstin from platform_tax_profile where id = 1`)[0]?.gstin).toBe("29ABCDE1234F1ZW");
  await page.reload();
  await expect(page.getByText("Invoices on")).toBeVisible();
  await page.goto("/admin/revenue");
  await expect(page.getByRole("heading", { name: "Platform revenue" })).toBeVisible();
  await expect(page.getByText("Agencies by plan")).toBeVisible();
});
