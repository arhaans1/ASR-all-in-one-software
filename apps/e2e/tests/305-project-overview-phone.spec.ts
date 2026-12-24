import { expect, test, type Browser, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * Project overview on a phone (reported 21 Dec 2026 at ~390 px): in List view each task row put the checkbox, title,
 * "Unassigned" menu, Team / Client pill, edit button and the up / down arrows on one line, so the menu covered the task
 * names and the down arrow ran past the card. Now a row has the name (it wraps), one badge that is the "Assign to" menu
 * and a ⋯ for the rest, on a phone and a computer alike. SHOTS=<dir> saves a screenshot at each width.
 */
async function phoneAs(browser: Browser, email: string, width: number) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto("/login?method=password");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}

async function fitsScreen(page: Page, what: string) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
  expect(scroll, `${what} is ${scroll}px wide on a ${width}px screen`).toBeLessThanOrEqual(width);
}

const TEAM_TASKS = ["Welcome call with the client", "Market research", "Audience and customer research", "Competitor research"];

test("project overview: task rows fit a phone (no menu over the names, nothing past the card) and a computer", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { email, subAccountId } = await newWorkspace(page, "PhoneProject");
  await page.goto(`/s/${subAccountId}/dashboard/project`);
  await page.getByRole("button", { name: "New project" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project name").fill("HealthWala launch");
  await dialog.getByLabel("Start from").selectOption("");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/dashboard\/project\?project=[0-9a-f-]{36}/);
  const projectUrl = new URL(page.url()).pathname + new URL(page.url()).search;

  await page.getByRole("button", { name: "Add phase" }).click();
  await expect(page.getByText("Phase 1").first()).toBeVisible();
  const add = async (name: string, who: "team" | "client") => {
    await page.getByLabel("New task").first().fill(name);
    await page.getByLabel("Who does it").first().selectOption(who);
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    await expect(page.getByLabel(`Done: ${name}`)).toBeVisible();
  };
  for (const name of TEAM_TASKS) await add(name, "team");
  await add("Approve the research summary", "client");

  // A computer: the list is wide enough for one row per task (the menu beside the title, not under it).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(projectUrl);
  for (const name of TEAM_TASKS) {
    const title = (await page.locator("[data-task-row]").filter({ hasText: name }).getByText(name, { exact: true }).boundingBox())!;
    const menu = (await page.getByLabel(`Assign: ${name}`).boundingBox())!;
    expect(menu.x, `${name}: the menu sits to the right of the title`).toBeGreaterThan(title.x + title.width);
    expect(Math.abs(menu.y + menu.height / 2 - (title.y + title.height / 2)), `${name}: one row`).toBeLessThan(menu.height);
  }

  for (const width of [360, 390, 430]) {
    const phone = await phoneAs(browser, email, width);
    await phone.goto(projectUrl);
    await expect(phone.getByLabel(`Done: ${TEAM_TASKS[0]}`)).toBeVisible();
    await fitsScreen(phone, `List view at ${width}px`);
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/${width}-project-list.png`, fullPage: true });

    for (const name of TEAM_TASKS) {
      const row = phone.locator("[data-task-row]").filter({ hasText: name });
      const r = (await row.boundingBox())!;
      const title = (await row.getByText(name, { exact: true }).boundingBox())!;
      const menu = (await phone.getByLabel(`Assign: ${name}`).boundingBox())!;
      const more = (await row.getByRole("button", { name: `Task options: ${name}` }).boundingBox())!;
      // The name has room, and the badge sits beside it instead of on top of it.
      expect(title.width, `${name}: the title has room at ${width}px`).toBeGreaterThan(width * 0.25);
      expect(menu.x, `${name}: the badge is beside the title at ${width}px`).toBeGreaterThanOrEqual(title.x + title.width - 1);
      // Every control stays inside the row (and so inside the card).
      expect(more.x + more.width, `${name}: the ⋯ is inside the row at ${width}px`).toBeLessThanOrEqual(r.x + r.width + 0.5);
      expect(more.x, `${name}: the ⋯ doesn't cover the badge at ${width}px`).toBeGreaterThanOrEqual(menu.x + menu.width - 0.5);
    }
    // The phase header's button and the "Add a task…" row fit too.
    const card = (await phone.locator("[data-project-board]").boundingBox())!;
    const phaseMore = (await phone.getByRole("button", { name: /^Phase options/ }).first().boundingBox())!;
    expect(phaseMore.x + phaseMore.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
    await phone.getByLabel("New task").first().fill("One more");
    const addButton = (await phone.getByRole("button", { name: "Add", exact: true }).first().boundingBox())!;
    expect(addButton.x + addButton.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
    await phone.getByLabel("New task").first().fill("");
    expect((await phone.getByLabel("New task").first().boundingBox())!.width).toBeGreaterThan(width * 0.5);

    // Team notes: a screen of their own, with every part of the header on its own (the old one collided).
    await phone.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Team notes/ }).click();
    const notes = phone.locator("[data-team-notes]");
    await expect(notes).toBeVisible();
    if (!(await notes.getByRole("tab").count())) await notes.getByRole("button", { name: "New note" }).click();
    await expect(notes.getByLabel("Note title")).toBeVisible();
    const n = (await notes.boundingBox())!;
    expect(Math.round(n.x)).toBe(0);
    expect(Math.round(n.width)).toBe(width);
    expect(n.height).toBeGreaterThan(780);
    const parts = [];
    for (const el of [notes.getByRole("heading", { name: "Team notes" }), notes.getByRole("tablist"), notes.getByLabel("Note title"), notes.locator("[data-note-status]"), notes.locator("[data-note-scroll]"), notes.locator("footer")]) parts.push((await el.boundingBox())!);
    for (const [i, b] of parts.slice(1).entries()) expect(b.y, `part ${i + 1} is under the one before it at ${width}px`).toBeGreaterThanOrEqual(parts[i]!.y + parts[i]!.height - 0.5);
    await fitsScreen(phone, `Team notes at ${width}px`);
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/${width}-project-notes.png` });
    // The phone's Back button closes them.
    await phone.goBack();
    await expect(notes).toBeHidden();
    await expect(phone.locator("[data-project-board]")).toBeVisible();

    // Board and Timeline fit the screen too (the timeline scrolls inside its own card).
    await phone.goto(`${projectUrl}&view=board`);
    await expect(phone.getByTestId("project-kanban")).toBeVisible();
    await fitsScreen(phone, `Board view at ${width}px`);
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/${width}-project-board.png`, fullPage: true });
    await phone.goto(`${projectUrl}&view=timeline`);
    await expect(phone.getByTestId("project-timeline")).toBeVisible();
    await fitsScreen(phone, `Timeline view at ${width}px`);
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/${width}-project-timeline.png`, fullPage: true });
    await phone.context().close();
  }
});
