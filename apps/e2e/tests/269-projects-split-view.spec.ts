import { expect, test } from "@playwright/test";
import { createClientAccount, db, newWorkspace, signInAdded, unique, uniquePhone } from "./helpers";

// docs/COMM-HUB.md "Projects in the Client Hub": projects moved into the Client Hub. The old Projects page redirects;
// Clients has the stage chips (each a filter) and warning counts, each client row its project's status, and the
// client header the stage pill and "+ New project" from a template.
test("projects in the Client Hub: stage chips filter the clients, the header shows the stage, + New project", async ({ page }) => {
  const { agencyId, subAccountId: first } = await newWorkspace(page, "Split");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for more client accounts
  const second = await createClientAccount(page, agencyId, "Second Studio");
  const third = await createClientAccount(page, agencyId, "Third Bakery");
  const projects = await db<{ id: string; sub_account_id: string }[]>`select id, sub_account_id from projects where agency_id = ${agencyId}`;
  expect(projects).toHaveLength(3); // one per new managed client account, from its funnel type
  const projectOf = (sub: string) => projects.find((p) => p.sub_account_id === sub)!.id;
  await db`update projects set status = 'closed' where id = ${projectOf(third)}`;
  await db`update projects set status = 'launched' where id = ${projectOf(first)}`;

  // The old page lands in the Hub; ?open= opens that client's Projects & Tasks.
  await page.goto(`/agency/${agencyId}/projects`);
  await page.waitForURL(new RegExp(`/agency/${agencyId}/chat$`));
  await expect(page.getByRole("navigation").getByRole("link", { name: "Projects", exact: true })).toHaveCount(0);
  const rail = page.getByRole("navigation", { name: "Chats" });
  await expect(rail.getByRole("tab", { name: /Clients/ })).toHaveAttribute("aria-selected", "true");
  const chip = (key: string) => rail.locator(`[data-stage-chip="${key}"]`);
  await expect(chip("active")).toHaveText("Active 1");
  await expect(chip("launched")).toHaveText("Launched 1");
  await expect(chip("paused")).toHaveText("Paused 0");
  await expect(chip("closed")).toHaveText("Closed 1");
  for (const w of ["onboarding", "pending_approval", "overdue"]) await expect(rail.locator(`[data-warning="${w}"]`)).toBeVisible();
  const rows = rail.getByTestId("comm-client-row");
  // The list opens on Active: launched and closed clients aren't on it.
  const only = async (key: string, name: string) => {
    await expect(chip(key)).toHaveAttribute("aria-pressed", "true");
    await expect(rail.getByRole("group", { name: "Stage" }).locator('[aria-pressed="true"]')).toHaveCount(1);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(name);
  };
  await only("active", "Second Studio");
  await chip("active").click(); // tapping it again keeps it
  await only("active", "Second Studio");

  // A chip switches the list; tapping it again goes back to Active, never to everyone.
  await chip("launched").click();
  await only("launched", "Split Clinic");
  await chip("closed").click();
  await only("closed", "Third Bakery");
  await chip("closed").click();
  await only("active", "Second Studio");
  await chip("paused").click();
  await expect(rows).toHaveCount(0);
  await rail.getByRole("button", { name: "Unread", exact: true }).click();
  await expect(chip("paused")).toHaveAttribute("aria-pressed", "false");
  await expect(rail.getByText("All caught up.")).toBeVisible();
  // All is there when it's asked for.
  await chip("all").click();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Third Bakery" })).toContainText("Closed");
  await expect(rows.filter({ hasText: "Split Clinic" })).toContainText("Launched");
  await chip("active").click();

  // Search finds clients at every stage; clearing it is Active again.
  const search = rail.getByRole("searchbox");
  await search.fill("bakery");
  await expect(rows).toHaveCount(1);
  await expect(rail.locator("[data-rail-other-clients]")).toContainText("Third Bakery");
  await search.fill("");
  await only("active", "Second Studio");

  // A link to a client at another stage opens it, with its row on the list and highlighted.
  await page.goto(`/agency/${agencyId}/chat?c=${third}`);
  await only("closed", "Third Bakery");
  await expect(rows).toHaveAttribute("aria-current", "page");
  // So does opening one from the search, and the next visit starts on Active again.
  await search.fill("split");
  await rows.filter({ hasText: "Split Clinic" }).click();
  await page.waitForURL(new RegExp(`c=${first}`));
  await search.fill("");
  await only("launched", "Split Clinic");
  await expect(rows).toHaveAttribute("aria-current", "page");
  await page.goto(`/agency/${agencyId}/chat`);
  await only("active", "Second Studio");

  // The client header: its stage, which opens Projects & Tasks; change the status there.
  await rows.filter({ hasText: "Second Studio" }).click();
  await page.waitForURL(new RegExp(`c=${second}`));
  const pill = page.locator("[data-client-stage-pill]");
  await expect(pill).toHaveAttribute("data-client-stage-pill", "active");
  await pill.click();
  await page.waitForURL(/tab=projects/);
  await page.getByRole("button", { name: /^Project status/ }).click();
  await page.getByRole("menuitem", { name: "In progress" }).click();
  await expect(page.getByText("Status: In progress")).toBeVisible();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from projects where id = ${projectOf(second)}`)[0]!.status).toBe("in_progress");

  // + New project from the header: an empty board, back on Projects & Tasks with a switch between the two.
  await page.getByRole("button", { name: "+ New project" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Project name").fill("Ads Retainer");
  await dialog.getByLabel("Start from").selectOption("");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/tab=projects&project=[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Ads Retainer" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Projects" }).getByRole("link")).toHaveCount(2);
  const made = await db<{ sub_account_id: string }[]>`select sub_account_id from projects where agency_id = ${agencyId} and name = 'Ads Retainer'`;
  expect(made.map((p) => p.sub_account_id)).toEqual([second]);

  // My board's project links and old ?open= links open the client's Projects & Tasks.
  await page.goto(`/agency/${agencyId}/projects?open=${projectOf(third)}`);
  await page.waitForURL(new RegExp(`c=${third}&tab=projects&project=${projectOf(third)}`));
});

test("projects in the Client Hub on a phone: the chips fit, then the client with a way back", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Phone");
  // A long last message: its one-line preview on the client's row must not widen the list past the screen.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await page.getByRole("textbox", { name: "Message #General" }).fill("Requested a callback for Saturday morning about the new landing page, the ad scripts and the webinar slides");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByTestId("comm-messages").getByText("Requested a callback for Saturday")).toBeVisible();
  // The message shows at once, before it's saved: wait for the save before leaving the page.
  await expect.poll(async () => (await db`select count(*)::int as n from comm_messages where sub_account_id = ${subAccountId} and body like 'Requested a callback%'`)[0]?.n).toBe(1);
  await page.goto(`/agency/${agencyId}/chat`);
  const rail = page.getByRole("navigation", { name: "Chats" });
  await expect(rail.getByTestId("comm-client-row").filter({ hasText: "Phone Clinic" })).toContainText("Requested a callback");
  await expect(rail.locator('[data-stage-chip="active"]')).toHaveText("Active 1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await rail.getByTestId("comm-client-row").filter({ hasText: "Phone Clinic" }).click();
  await page.waitForURL(/c=[0-9a-f-]{36}/);
  await expect(rail).toBeHidden();
  await page.getByRole("link", { name: "All chats" }).click();
  await expect(rail).toBeVisible();
});

// docs/COMM-HUB.md "Who sees which clients": someone on the agency's team assigned to one client account only opens
// the Client Hub for that client (its chat and project), and nothing else of the agency.
test("an agency teammate assigned to one client sees just that client in the Client Hub", async ({ page, browser }) => {
  const { agencyId, subAccountId: first } = await newWorkspace(page, "Assign");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  const second = await createClientAccount(page, agencyId, "Assigned Studio");
  const email = `${unique("asha")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Add to team" }).click();
  await expect(inv).toBeHidden();
  const ctx = await browser.newContext();
  const asha = await ctx.newPage();
  await signInAdded(asha, "Asha Rao", email);
  await asha.waitForURL((u) => !u.pathname.startsWith("/invite"));
  // Assigned client accounts only (Team page → assigned accounts): no agency-wide membership, Agency staff on one client.
  const [user] = await db<{ id: string }[]>`select id from auth.users where email = ${email}`;
  await db`delete from memberships where user_id = ${user!.id} and agency_id = ${agencyId} and sub_account_id is null`;
  await db`insert into memberships (user_id, agency_id, sub_account_id, role_id, data_scope)
    values (${user!.id}, ${agencyId}, ${second}, (select id from roles where key = 'agency_staff' and agency_id is null), 'all')`;

  // The agency's home sends them to the Client Hub, the only item in their menu; other sections say no.
  await asha.goto(`/agency/${agencyId}`);
  await asha.waitForURL(new RegExp(`/agency/${agencyId}/chat`));
  await expect(asha.getByRole("navigation").getByRole("link", { name: "Client Hub", exact: true })).toBeVisible();
  await expect(asha.getByRole("navigation").getByRole("link", { name: "Client accounts", exact: true })).toHaveCount(0);
  await expect(asha.getByRole("navigation").getByRole("link", { name: "My board", exact: true })).toHaveCount(0);
  const rail = asha.getByRole("navigation", { name: "Chats" });
  await expect(rail.getByRole("tab")).toHaveCount(0); // no Team tab
  await expect(rail.getByTestId("comm-client-row")).toHaveCount(1);
  await expect(rail.getByTestId("comm-client-row")).toContainText("Assigned Studio");

  // They talk with the client as the agency's team and see its project.
  await rail.getByTestId("comm-client-row").click();
  await asha.waitForURL(new RegExp(`c=${second}`));
  const box = asha.getByRole("textbox", { name: "Message #General" });
  await box.fill("Hi, I'm Asha from the team.");
  await box.press("Control+Enter");
  await expect(asha.getByTestId("comm-messages").getByText("Hi, I'm Asha from the team.")).toBeVisible();
  await asha.getByRole("link", { name: "Projects & Tasks" }).click();
  await expect(asha.getByRole("button", { name: /^Project status/ })).toBeVisible();
  // Assigned to one client only: the project's own notes, not the agency's Team notes tabs.
  await expect(asha.locator("[data-team-notes]").getByRole("tab")).toHaveText(["Project notes"]);
  await expect(asha.locator("[data-team-notes]").getByRole("button", { name: "New note" })).toHaveCount(0);

  // Another client's chat and the rest of the agency stay closed.
  await asha.goto(`/agency/${agencyId}/chat?c=${first}`);
  await expect(asha.getByTestId("comm-messages")).toHaveCount(0);
  await asha.goto(`/agency/${agencyId}/team`);
  await expect(asha.getByRole("heading", { name: "You don't have access" })).toBeVisible();
  // In the client account their menu opens the Client Hub instead of the client's Team Chat.
  await asha.goto(`/s/${second}/dashboard`);
  await expect(asha.getByRole("navigation").getByRole("link", { name: "Client Hub", exact: true })).toHaveAttribute("href", `/agency/${agencyId}/chat?c=${second}`);
  await ctx.close();
});
