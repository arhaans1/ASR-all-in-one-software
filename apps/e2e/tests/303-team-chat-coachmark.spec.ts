import { expect, test, type Page } from "@playwright/test";
import { createAgency, db, signUp, unique, uniquePhone } from "./helpers";

// docs/ONBOARDING-REVAMP.md "Onboarding lock": while a "Managed by Agency" client is onboarding, Team Chat stays open
// (everything else sends them back to Onboarding) and a coachmark points at it: a ring on the menu item (on a phone,
// the menu button) and a callout with "Got it". The callout never blocks the page; after "Got it" the item keeps a
// subtle highlight; once onboarding is done both are gone.
test("team chat coachmark: shown to a locked client only, dismissible, and Team Chat stays open while the rest is locked", async ({ page, browser }) => {
  const owner = `${unique("coach")}@e2e.test`;
  await signUp(page, "Coach Owner", owner);
  const agencyId = await createAgency(page, `Coach Agency ${owner.slice(6, 12)}`);

  // A locked client account, and its client.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Coachmark Clinic");
  await dialog.getByLabel("Client's app access").selectOption("locked");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  const sub = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const coachKey = `asr:team-chat-coachmark:${sub}`;

  // The team never gets the coachmark.
  await page.goto(`/s/${sub}/dashboard/onboarding`);
  await expect(page.getByTestId("team-lock-banner")).toBeVisible();
  await expect(page.getByTestId("team-chat-coachmark")).toHaveCount(0);

  const email = `${unique("coachc")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Onboarding", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const client = await ctx.newPage();
  await signUp(client, "Riya Kapoor", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  // Desktop: the callout next to Team Chat in the sidebar, the item ringed and highlighted.
  await client.goto(`/s/${sub}/dashboard/onboarding`);
  const coach = client.getByTestId("team-chat-coachmark");
  const item = client.locator('aside [data-nav-icon="team_chat"]');
  await expect(coach).toBeVisible();
  await expect(coach).toContainText("Need help with the onboarding worksheet? Click Team Chat anytime to message our team.");
  await expect(coach).toHaveAttribute("data-side", "left");
  await expect(client.getByTestId("team-chat-coachmark-ring").first()).toBeVisible();
  await expect(item).toHaveAttribute("data-highlight", "");
  const [itemBox, coachBox] = [(await item.boundingBox())!, (await coach.boundingBox())!];
  expect(coachBox.x).toBeGreaterThan(itemBox.x + itemBox.width);
  expect(Math.abs(coachBox.y + coachBox.height / 2 - (itemBox.y + itemBox.height / 2))).toBeLessThan(24);

  // Every other module stays locked: back to Onboarding with the note.
  await client.goto(`/s/${sub}/contacts`);
  await client.waitForURL(new RegExp(`/s/${sub}/dashboard/onboarding\\?locked=1`));
  await expect(client.getByTestId("onboarding-lock-note")).toContainText("Complete your onboarding first to continue.");

  // "Got it": the callout goes (and stays gone), the subtle highlight stays.
  await coach.getByRole("button", { name: "Got it" }).click();
  await expect(coach).toHaveCount(0);
  await client.reload();
  await expect(item).toBeVisible();
  await expect(coach).toHaveCount(0);
  await expect(item).toHaveAttribute("data-highlight", "");

  // Team Chat itself opens (the ring over the item lets the click through) and the client can post.
  await client.evaluate((k) => localStorage.removeItem(k), coachKey);
  await client.reload();
  await expect(coach).toBeVisible();
  await item.click();
  await client.waitForURL(new RegExp(`/s/${sub}/team-chat`));
  await expect(client.getByText("This is the start of #General.")).toBeVisible();
  await expect(coach).toHaveCount(0);
  const composer = client.getByRole("textbox", { name: "Message #General" });
  await composer.fill("Hi! Quick question about the worksheet.");
  await composer.press("Enter");
  await expect(client.getByText("Hi! Quick question about the worksheet.")).toBeVisible();
  expect(await client.evaluate((k) => localStorage.getItem(k), coachKey)).toBe("1");

  // Phone width (390 px), dark mode: the callout points at the menu button and links to Team Chat.
  const phoneCtx = await browser.newContext({ storageState: await ctx.storageState(), viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const phone = await phoneCtx.newPage();
  await phone.goto(`/s/${sub}/dashboard/onboarding`);
  await phone.evaluate((k) => localStorage.removeItem(k), coachKey);
  await phone.reload();
  const phoneCoach = phone.getByTestId("team-chat-coachmark");
  await expect(phoneCoach).toBeVisible();
  await expect(phoneCoach).toHaveAttribute("data-side", "top");
  const menuBtn = (await phone.getByRole("button", { name: "Open menu" }).boundingBox())!;
  const phoneBox = (await phoneCoach.boundingBox())!;
  expect(phoneBox.y).toBeGreaterThan(menuBtn.y + menuBtn.height);
  expect(phoneBox.x + phoneBox.width).toBeLessThanOrEqual(390);
  await expectNoSideScroll(phone);
  // The menu button still opens the menu, with Team Chat highlighted in it.
  await phone.getByRole("button", { name: "Open menu" }).click();
  await expect(phone.getByRole("dialog").locator('[data-nav-icon="team_chat"]')).toHaveAttribute("data-highlight", "");
  await phone.keyboard.press("Escape");
  await phoneCoach.getByRole("link", { name: "Open Team Chat" }).click();
  await phone.waitForURL(new RegExp(`/s/${sub}/team-chat`));
  await expect(phoneCoach).toHaveCount(0);
  await phoneCtx.close();

  // Onboarding done (the account opens): no coachmark and no highlight, even with nothing remembered.
  await db`update sub_accounts set onboarding_lock = 'open' where id = ${sub}`;
  await client.goto(`/s/${sub}/dashboard/onboarding`);
  await client.evaluate((k) => localStorage.removeItem(k), coachKey);
  await client.reload();
  await expect(item).toBeVisible();
  await expect(item).not.toHaveAttribute("data-highlight", "");
  await expect(coach).toHaveCount(0);
  await ctx.close();
});

async function expectNoSideScroll(p: Page) {
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}
