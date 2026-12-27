import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

const ONBOARDING = [
  "Fill in the onboarding form",
  "Upload your logo",
  "Upload your photos",
  "Upload testimonials & case studies",
  "Give us Meta Ads access",
  "Share your Razorpay keys or login",
  "Share your domain login or DNS access",
];

// docs/ONBOARDING-REVAMP.md §2: the client account's Dashboard has Onboarding and Project overview tabs; the Project
// overview stays locked for the client (the team still sees it, with a note) until every onboarding step is done.
test("dashboard tabs: the project overview is locked for the client until onboarding is complete; list, board and timeline", async ({ page, browser }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Tabs");

  // The account's project started from the first funnel type; the team switches it to VSL call booking and rebuilds it
  // from the Project overview tab.
  await page.goto(`/s/${sub}/dashboard`);
  await page.locator('a[data-tab="project"]').click();
  await page.waitForURL(/dashboard\/project/);
  const card = page.getByTestId("funnel-launch");
  await card.getByLabel("Funnel type").selectOption("vsl_call");
  await card.getByLabel(/Also rebuild/).check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Funnel type saved and the project rebuilt.")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^VSL Call Booking Funnel/ })).toBeVisible();
  // The team sees it (it's their board) with a note that the client can't yet, what's missing, and a preview.
  const note = page.getByTestId("client-lock-note");
  await expect(note).toContainText("Your client can't see this yet. It unlocks for them when onboarding is done (0/7).");
  await expect(note).toContainText("You can see it because you're on the team.");
  await expect(note.getByRole("list", { name: "Still missing" }).getByRole("listitem")).toHaveCount(7);
  await expect(page.getByRole("navigation", { name: "Dashboard sections" }).getByLabel("Hidden from the client until onboarding is complete")).toBeVisible();
  await note.getByRole("link", { name: "Preview as client" }).click();
  await page.waitForURL(/preview=client/);
  await expect(page.getByTestId("project-locked").getByRole("heading", { name: "Your project overview unlocks after onboarding" })).toBeVisible();
  await expect(page.getByLabel(`Done: ${ONBOARDING[0]}`)).toHaveCount(0);
  await page.getByRole("link", { name: "Back to the team view" }).click();
  await expect(page.getByLabel(`Done: ${ONBOARDING[0]}`)).toBeVisible();

  // The client joins with only "Onboarding".
  const email = `${unique("tabs")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Onboarding", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Meera Iyer", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  // The client sees the same tabs; Project overview is locked and says what's missing.
  await client.goto(`/s/${sub}/dashboard`);
  const tabs = client.getByRole("navigation", { name: "Dashboard sections" });
  await expect(tabs.getByRole("link")).toHaveText(["Dashboard", "Onboarding0/7 steps", "Project overview"]);
  await expect(tabs.getByLabel("Locked until onboarding is complete")).toBeVisible();
  await expect(client.getByTestId("project-pulse").getByText("Let's get your project started")).toBeVisible();
  await expect(client.getByTestId("project-pulse").getByText("0/7")).toBeVisible();
  await expect(client.getByTestId("pulse-arc")).toHaveCount(0); // no stray dot at 0 of 7
  await tabs.getByRole("link", { name: /Project overview/ }).click();
  const locked = client.getByTestId("project-locked");
  await expect(locked.getByRole("heading", { name: "Your project overview unlocks after onboarding" })).toBeVisible();
  await expect(locked.getByRole("listitem")).toHaveCount(7);
  await expect(client.getByLabel(`Done: ${ONBOARDING[0]}`)).toHaveCount(0); // no tasks behind the lock
  await locked.getByRole("link", { name: "Continue onboarding" }).click();
  await client.waitForURL(/dashboard\/onboarding/);
  await expect(client.getByRole("heading", { name: "Your details" }).first()).toBeVisible();

  // The client's own Account owner holds every module, Projects too, and the lock still holds for them.
  await db`update memberships set role_id = (select id from roles where key = 'sub_owner')
    where sub_account_id = ${sub} and user_id = (select id from profiles where email = lower(${email}))`;
  await client.goto(`/s/${sub}/dashboard/project`);
  await expect(client.getByTestId("project-locked")).toBeVisible();
  await expect(client.getByLabel(`Done: ${ONBOARDING[0]}`)).toHaveCount(0);

  // The team ticks the onboarding steps (covered another way); the lock lifts for the client.
  await page.goto(`/s/${sub}/dashboard/project`);
  const banner = page.getByTestId("client-lock-note");
  for (const [i, name] of ONBOARDING.entries()) {
    const box = page.getByLabel(`Done: ${name}`);
    await expect(box).toBeEnabled(); // the board waits for the previous tick to save
    await box.click();
    // The last tick completes the phase, which then folds away along with the banner.
    if (i < ONBOARDING.length - 1) await expect(banner).toContainText(`(${i + 1}/7)`);
  }
  await expect(banner).toHaveCount(0);
  const [project] = await db<{ id: string }[]>`select id from projects where sub_account_id = ${sub}`;
  const open = await db`select count(*)::int as n from project_tasks where project_id = ${project!.id} and is_onboarding and not done`;
  expect(open[0]!.n).toBe(0);

  await client.goto(`/s/${sub}/dashboard/project`);
  await expect(client.getByTestId("project-locked")).toHaveCount(0);
  await expect(client.getByRole("heading", { name: /^VSL Call Booking Funnel/ })).toBeVisible();
  await expect(client.getByText("Research & Strategy").first()).toBeVisible(); // onboarding is done, the next phase is open
  await client.getByRole("tab", { name: "Board" }).click();
  await expect(client.getByTestId("project-kanban")).toBeVisible();
  await client.getByRole("tab", { name: "Timeline" }).click();
  await expect(client.getByTestId("project-timeline")).toBeVisible();
  await ctx.close();

  // The team changes the status from the overview.
  await page.getByRole("button", { name: /^Project status/ }).click();
  await page.getByRole("menuitem", { name: "Ready to launch" }).click();
  await expect(page.getByText("Status: Ready to launch")).toBeVisible();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from projects where id = ${project!.id}`)[0]!.status).toBe("ready_to_launch");
});
