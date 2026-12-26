import { expect, test, type Page } from "@playwright/test";
import { createClientAccount, db, newWorkspace, signUp, unique } from "./helpers";

// docs/COMM-HUB.md "Archived clients": the agency owner archives a client's project; the client leaves the Client Hub for
// everyone, and only the owner finds it under Archived, with Unarchive.
test("the agency owner archives a client, the team stops seeing it, and Unarchive brings it back", async ({ page, browser }) => {
  test.slow();
  const { agencyId } = await newWorkspace(page, "Keep");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for more client accounts
  const sub = await createClientAccount(page, agencyId, "Arali Workshops");
  const [project] = await db<{ id: string }[]>`select id from projects where sub_account_id = ${sub}`;
  const status = async () => (await db<{ status: string }[]>`select status from projects where id = ${project!.id}`)[0]!.status;

  // A teammate who works across every client.
  const email = `${unique("staff")}@e2e.test`;
  const ctx = await browser.newContext();
  const staff = await ctx.newPage();
  await signUp(staff, "Asha Rao", email);
  await db`insert into memberships (user_id, agency_id, role_id, data_scope)
    select u.id, ${agencyId}, r.id, 'all' from auth.users u, roles r where u.email = ${email} and r.key = 'agency_staff' and r.agency_id is null`;

  const hub = `/agency/${agencyId}/chat`;
  const railOf = (p: Page) => p.getByRole("navigation", { name: "Chats" });
  const rows = (p: Page) => railOf(p).getByTestId("comm-client-row");
  const chip = (p: Page, key: string) => railOf(p).locator(`[data-stage-chip="${key}"]`);

  // The teammate sees the client and its project, but no Archived filter and no Archived status.
  await staff.goto(hub);
  await expect(rows(staff)).toHaveCount(2);
  await expect(chip(staff, "active")).toHaveText("Active 2");
  await expect(chip(staff, "archived")).toHaveCount(0);
  await staff.goto(`${hub}?c=${sub}&tab=projects`);
  await staff.getByRole("button", { name: /^Project status/ }).click();
  await expect(staff.getByRole("menuitem", { name: "Closed" })).toBeVisible();
  await expect(staff.getByRole("menuitem", { name: /Archive/ })).toHaveCount(0);

  // The owner archives it from the status menu: off the list and the counts, under Archived.
  await page.goto(`${hub}?c=${sub}&tab=projects`);
  await expect(chip(page, "archived")).toHaveText("Archived 0");
  await page.getByRole("button", { name: /^Project status/ }).click();
  await page.getByRole("menuitem", { name: /^Archived/ }).click();
  await expect(page.getByTestId("project-archived")).toBeVisible();
  await expect.poll(status).toBe("archived");
  await expect(chip(page, "archived")).toHaveText("Archived 1");
  await expect(chip(page, "active")).toHaveText("Active 1");
  await expect(rows(page).filter({ hasText: "Arali Workshops" })).toHaveCount(0);

  // The teammate: not on the list, in the counts or by address.
  await staff.goto(hub);
  await expect(rows(staff)).toHaveCount(1);
  await expect(chip(staff, "active")).toHaveText("Active 1");
  await expect(chip(staff, "archived")).toHaveCount(0);
  await staff.goto(`${hub}?c=${sub}&tab=projects`);
  await expect(railOf(staff)).toBeVisible();
  await expect(staff.getByText("Arali Workshops")).toHaveCount(0);
  await expect(staff.getByRole("button", { name: /^Project status|^Unarchive/ })).toHaveCount(0);

  // The owner on a phone: Archived → the client → Projects & Tasks → Unarchive, without knowing its address.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(hub);
  await railOf(page).getByRole("tab", { name: /Clients/ }).click();
  await chip(page, "archived").click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Archived");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await rows(page).click();
  await page.waitForURL(new RegExp(`c=${sub}`));
  await expect(page.getByRole("button", { name: "Unarchive" })).toBeVisible(); // in the header of the chat, too
  await page.getByRole("link", { name: "Projects & Tasks" }).click();
  await expect(page.getByTestId("project-archived")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByTestId("project-archived").getByRole("button", { name: "Unarchive" }).click();
  await expect(page.getByTestId("project-archived")).toHaveCount(0);
  await expect.poll(status).toBe("in_progress");

  // Back for the teammate.
  await staff.goto(hub);
  await expect(rows(staff)).toHaveCount(2);

  // On a computer, archived earlier (straight in the database): the status menu brings it back as well.
  await db`update projects set status = 'archived' where id = ${project!.id}`;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(hub);
  await chip(page, "archived").click();
  await rows(page).filter({ hasText: "Arali Workshops" }).click();
  await page.waitForURL(new RegExp(`c=${sub}`));
  await page.getByRole("link", { name: "Projects & Tasks" }).click();
  await page.getByRole("button", { name: /^Project status/ }).click();
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  await expect.poll(status).toBe("in_progress");
  await expect(chip(page, "archived")).toHaveText("Archived 0");
  await expect(rows(page).filter({ hasText: "Arali Workshops" })).toHaveCount(0); // still on the Archived filter
  await chip(page, "archived").click();
  await expect(rows(page)).toHaveCount(2);
  await ctx.close();
});
