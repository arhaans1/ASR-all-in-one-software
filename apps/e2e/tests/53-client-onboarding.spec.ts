import { expect, test } from "@playwright/test";
import { newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("client onboarding: the client sees what's waiting on them, ticks it off (and undoes it); can't tick the team's tasks; the team sees it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Kickoff");

  // A project with a team task and two client tasks.
  await page.goto(`/s/${subAccountId}/dashboard/project`);
  await page.getByRole("button", { name: "New project" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project name").fill("Funnel build");
  await dialog.getByLabel("Start from").selectOption("");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/dashboard\/project\?project=[0-9a-f-]{36}/);
  const projectUrl = page.url();
  await page.getByRole("button", { name: "Add phase" }).click();
  const add = async (name: string, who: "team" | "client") => {
    await page.getByLabel("New task").first().fill(name);
    await page.getByLabel("Who does it").first().selectOption(who);
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    await expect(page.getByLabel(`Done: ${name}`)).toBeVisible();
  };
  await add("Write the sales page", "team");
  await add("Send us your logo", "client");
  await add("Share your testimonials", "client");

  // A private note beside the tasks (the client must never get it).
  const notes = page.locator("[data-team-notes]");
  await notes.getByRole("button", { name: "New note" }).click();
  await notes.getByLabel("Note", { exact: true }).click();
  await page.keyboard.type("Secret for the team");
  await expect(notes.locator('[data-note-status="saved"]')).toBeVisible();

  // The team's Dashboard shows what's with the client.
  await page.goto(`/s/${subAccountId}/dashboard`);
  await expect(page.getByTestId("project-pulse").getByText("2 waiting on the client")).toBeVisible();

  // The client joins with only "Onboarding".
  const email = `${unique("client")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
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
  await signUp(client, "Priya Nair", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${subAccountId}`));

  // The client's Dashboard: the project at a glance, then the Project overview tab (a blank board has no onboarding
  // steps, so it isn't locked).
  await client.goto(`/s/${subAccountId}/dashboard`);
  await expect(client.getByTestId("project-pulse").getByText("2 waiting on you")).toBeVisible();
  await client.getByRole("link", { name: /Project overview/ }).first().click();
  await client.waitForURL(/dashboard\/project/);
  await expect(client.getByRole("heading", { name: /^Funnel build/ })).toBeVisible();
  await expect(client.getByText("2 waiting on you")).toBeVisible();
  const steps = client.locator("#steps");
  // The Road to launch, written to the client; the status is to read, and nothing of the team's notes is on the page.
  await expect(client.getByRole("region", { name: "Road to launch" }).locator("[data-road-waiting]")).toHaveText("Waiting on you: Send us your logo +1 more");
  await expect(client.locator("[data-project-status]")).toHaveText("Onboarding");
  await expect(client.getByRole("button", { name: /^Project status/ })).toHaveCount(0);
  await expect(client.locator("[data-team-notes]")).toHaveCount(0);
  expect(await client.content()).not.toMatch(/Team notes|Secret for the team/);
  await expect(steps.getByText("Write the sales page")).toHaveCount(0); // the team's tasks aren't the client's steps
  await expect(client.getByLabel("Done: Write the sales page")).toBeDisabled(); // the board is read-only for the client

  // The first step is open: tick it off.
  await expect(steps.getByRole("button", { name: /Send us your logo/ })).toHaveAttribute("aria-expanded", "true");
  await steps.getByRole("button", { name: "Mark as done" }).click();
  await expect(client.getByText("Done. Thank you!")).toBeVisible();
  await expect(client.getByText("1 waiting on you")).toBeVisible();
  // The next one opens by itself.
  await expect(steps.getByRole("button", { name: /Share your testimonials/ })).toHaveAttribute("aria-expanded", "true");
  await steps.getByRole("button", { name: "Done (1)" }).click();
  await expect(steps.getByRole("listitem").filter({ hasText: "Send us your logo" })).toBeVisible();

  // The team sees the client's tick.
  await page.goto(projectUrl);
  await expect(page.getByLabel("Done: Send us your logo")).toBeChecked();
  await expect(page.getByLabel("Done: Write the sales page")).not.toBeChecked();

  // Undo on the client's side; then both steps done → nothing waiting.
  await steps.getByRole("listitem").filter({ hasText: "Send us your logo" }).getByRole("button", { name: "Undo" }).click();
  await expect(client.getByText("2 waiting on you")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Done: Send us your logo")).not.toBeChecked();
  for (const name of ["Send us your logo", "Share your testimonials"]) {
    const head = steps.getByRole("button", { name: new RegExp(name) });
    // Opening a step closes the others; the page refreshes after each tick, so retry until it's open.
    await expect(async () => {
      if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
      await expect(head).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
    }).toPass();
    await steps.locator("div.rounded-xl").filter({ hasText: name }).getByRole("button", { name: "Mark as done" }).click();
    await expect(steps.getByRole("button", { name: new RegExp(name) })).toHaveCount(0);
  }
  await expect(client.getByText("Nothing waiting on you")).toBeVisible();
  await expect(steps.getByText("Nothing is waiting on you right now.")).toBeVisible();

  // The old pages lead to the Dashboard tabs; the sidebar has neither "Projects" nor "Client onboarding".
  await client.goto(`/s/${subAccountId}/onboarding`);
  await client.waitForURL(/dashboard\/onboarding/);
  await expect(client.getByRole("navigation").getByRole("link", { name: "Client onboarding", exact: true })).toHaveCount(0);
  await page.goto(`/s/${subAccountId}/projects`);
  await page.waitForURL(/dashboard\/project/);
  await expect(page.getByRole("navigation").getByRole("link", { name: "Projects", exact: true })).toHaveCount(0);
  await ctx.close();
});
