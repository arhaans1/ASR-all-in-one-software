import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * Team notes with more notes than fit (reported 29 Dec 2026): the tabs ran off the side of the card, with a sliver of
 * the 4th beside "+ New" and no way to reach it with a mouse. Now only whole tabs show, the open note always among them,
 * and "+N more" lists every note. SHOTS=<dir> saves screenshots, light and dark.
 */
const TITLES = ["Notes", "Important Links", "Logins", "TEst", "Brand voice and words we never use in the ads", "Billing"];

const panel = (p: Page) => p.locator("[data-team-notes]");
const more = (p: Page) => panel(p).getByRole("button", { name: /^\+\d+ more/ });
const menu = (p: Page) => panel(p).locator("[data-all-notes]");
const option = (p: Page, name: string) => menu(p).getByRole("option", { name, exact: true });
const title = (p: Page) => panel(p).getByLabel("Note title");

/** Every tab, "+N more" and "+ New" are whole, inside the card and beside each other; the counts add up. */
async function wholeTabs(p: Page, total: number, open: string, what: string) {
  await expect(panel(p).locator("[data-note-tabs=ready]")).toBeVisible();
  await expect(panel(p).getByRole("tab", { selected: true })).toHaveText(open);
  await expect(async () => {
    const card = (await panel(p).boundingBox())!;
    const tabs = await panel(p).getByRole("tab").all();
    const overflow = await more(p).count();
    if (overflow) expect(await more(p).innerText()).toContain(`+${total - tabs.length} more`);
    else expect(tabs).toHaveLength(total);
    const row = [...tabs, ...(overflow ? [more(p)] : []), panel(p).getByRole("button", { name: "New note" })];
    let end = card.x;
    for (const el of row) {
      const b = (await el.boundingBox())!;
      expect(b.x, `${what}: nothing overlaps`).toBeGreaterThanOrEqual(end - 0.5);
      end = b.x + b.width;
    }
    expect(end, `${what}: inside the card`).toBeLessThanOrEqual(card.x + card.width - 8);
    const list = panel(p).getByRole("tablist");
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${what}: nothing to scroll to`).toBe(true);
    expect(await list.evaluate((el) => [...el.children].every((t) => t.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5)), `${what}: no tab is cut`).toBe(true);
  }).toPass({ timeout: 10_000 });
}

async function shot(p: Page, name: string) {
  if (!process.env.SHOTS) return;
  for (const theme of ["light", "dark"]) {
    await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    await panel(p).screenshot({ path: `${process.env.SHOTS}/${name}-${theme}.png`, animations: "disabled" });
  }
  await p.evaluate(() => (document.documentElement.dataset.theme = "light"));
}

test("team notes: with 3, 6 and 15 notes every one is a click away, on a computer and a phone", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId, email } = await newWorkspace(page, "ManyNotes");
  const hub = `/agency/${agencyId}/chat?c=${subAccountId}&tab=projects`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(hub);

  // Notes made one after the other: each new one opens as a whole tab, however many there are.
  const add = async (name: string, total: number) => {
    await panel(page).getByRole("button", { name: "New note" }).click();
    await expect(title(page)).toHaveValue("");
    await title(page).fill(name);
    await wholeTabs(page, total, name, `after adding ${name}`);
    await expect(panel(page).locator('[data-note-status="saved"]')).toBeVisible();
  };
  await add("Notes", 1);
  await expect(more(page)).toHaveCount(0);
  await add("Logins", 2);
  await add("TEst", 3);
  await expect(more(page), "three short notes are plain tabs").toHaveCount(0);
  await shot(page, "desktop-3");
  await db`delete from team_notes where sub_account_id = ${subAccountId}`;
  await page.reload();
  for (const [i, t] of TITLES.entries()) await add(t, i + 1);
  await expect(more(page)).toBeVisible();

  // Every note, from the menu.
  await page.reload();
  for (const t of [...TITLES].reverse()) {
    await more(page).click();
    await expect(menu(page).getByRole("option")).toHaveText(TITLES);
    await option(page, t).click();
    await expect(menu(page)).toHaveCount(0);
    await expect(title(page)).toHaveValue(t);
    await wholeTabs(page, TITLES.length, t, `${t} from the menu`);
  }
  // What's typed is kept when switching through the menu.
  await more(page).click();
  await option(page, "Billing").click();
  await expect(title(page)).toHaveValue("Billing");
  await panel(page).getByLabel("Note", { exact: true }).click();
  await page.keyboard.type("Invoices go to accounts.");
  await more(page).click();
  await expect(option(page, "Billing")).toHaveAttribute("aria-selected", "true");
  await shot(page, "desktop-6-open");
  await option(page, "TEst").click();
  await expect(title(page)).toHaveValue("TEst");
  await expect.poll(async () => (await db`select content from team_notes where sub_account_id = ${subAccountId} and title = 'Billing'`)[0]!.content).toBe("Invoices go to accounts.");

  // The keyboard: arrows and Enter pick, Escape gives the focus back; a click outside closes it.
  await more(page).focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("listbox")).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveValue("Billing");
  await panel(page).getByRole("tab", { selected: true }).focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveValue("Notes");
  await more(page).click();
  await panel(page).getByRole("heading", { name: "Team notes" }).click();
  await expect(menu(page)).toHaveCount(0);

  // 15 notes: a search box, and the menu scrolls inside the card, also in a low window. The same on the Project overview.
  await db`insert into team_notes (agency_id, sub_account_id, title, content, created_at) select ${agencyId}, ${subAccountId}, 'Extra ' || i, '', now() + i * interval '1 second' from generate_series(1, 9) i`;
  for (const url of [hub, `/s/${subAccountId}/dashboard/project`]) {
    for (const [width, height] of [[1440, 900], [1280, 600], [1100, 800]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(url);
      const what = `${url} at ${width}x${height}`;
      await wholeTabs(page, 15, "Notes", what);
      await more(page).click();
      const m = (await menu(page).boundingBox())!;
      const card = (await panel(page).boundingBox())!;
      expect(m.y + m.height, `${what}: the menu ends inside the card`).toBeLessThanOrEqual(card.y + card.height);
      expect(m.height, `${what}: the menu has room for a few notes`).toBeGreaterThan(200);
      await expect(menu(page).getByLabel("Find a note")).toBeFocused();
      if (url === hub && width === 1440) await shot(page, "desktop-15-open");
      await page.keyboard.type("nothing like it");
      await expect(menu(page)).toContainText("No note matches");
      await menu(page).getByLabel("Find a note").fill("extra 9");
      await expect(menu(page).getByRole("option")).toHaveText(["Extra 9"]);
      await page.keyboard.press("Enter");
      await expect(title(page)).toHaveValue("Extra 9");
      await wholeTabs(page, 15, "Extra 9", what);
    }
  }

  // A phone: the notes' own screen, by touch.
  for (const width of [360, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const phone = await ctx.newPage();
    await phone.goto("/login?method=password");
    await phone.getByLabel("Email").fill(email);
    await phone.getByLabel("Password").fill("e2e-password-1");
    await phone.getByRole("button", { name: "Sign in" }).click();
    await phone.waitForURL((u) => !u.pathname.startsWith("/login"));
    for (const url of [hub, `/s/${subAccountId}/dashboard/project`]) {
      await phone.goto(url);
      await phone.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Team notes/ }).tap();
      await wholeTabs(phone, 15, "Notes", `phone ${width}`);
      for (const t of ["Extra 9", TITLES[4]!, "TEst"]) {
        await more(phone).tap();
        await expect(menu(phone).getByRole("option")).toHaveCount(15);
        await expect(menu(phone).getByLabel("Find a note"), "no keyboard over the list").not.toBeFocused();
        if (t === "TEst" && width === 390 && url === hub) await shot(phone, "phone-15-open");
        await option(phone, t).tap();
        await expect(title(phone)).toHaveValue(t);
        await wholeTabs(phone, 15, t, `phone ${width}, ${t}`);
      }
      if (width === 390 && url === hub) await shot(phone, "phone-15");
      await panel(phone).getByRole("button", { name: "New note" }).click({ trial: true });
    }
    await ctx.close();
  }
});
