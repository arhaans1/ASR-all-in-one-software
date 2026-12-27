import { expect, test } from "@playwright/test";
import { createAgency, db, signUp, unique, uniquePhone } from "./helpers";

// docs/ONBOARDING-REVAMP.md "Onboarding lock": a managed client account locked until onboarding is complete keeps the
// client's own logins on the Onboarding tab, Team Chat and the Library (every other page sends them back with a note; the menu shows the rest
// with a lock), while the agency team sees everything and can unlock it by hand.
test("onboarding lock: the client only reaches Onboarding, Team Chat and the Library until the team unlocks it", async ({ page, browser }) => {
  const owner = `${unique("lock")}@e2e.test`;
  await signUp(page, "Lock Owner", owner);
  const agencyId = await createAgency(page, `Lock Agency ${owner.slice(5, 11)}`);

  // The agency's Library folders: new managed clients get them.
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByTestId("template-tab-client_assets")).toBeVisible();

  // The New client account dialog sets it.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Locked Clinic");
  await dialog.getByLabel("Client's app access").selectOption("locked");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  const sub = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // The team isn't held: the Dashboard opens, and the Onboarding tab says the client is.
  await page.goto(`/s/${sub}/dashboard`);
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/dashboard$`));
  await page.goto(`/s/${sub}/dashboard/onboarding`);
  await expect(page.getByTestId("team-lock-banner")).toContainText("The app is locked for your client until onboarding is complete: they only see Onboarding, Team Chat and the Library");
  // An address that isn't a page is still a plain 404 for them.
  await page.goto(`/s/${sub}/dashboard/contacts`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // The client joins with Onboarding and Contacts.
  const email = `${unique("lockc")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Onboarding", exact: true }).check();
  await inv.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await inv.getByRole("checkbox", { name: "Project Studio", exact: true }).check();
  await inv.getByRole("checkbox", { name: "Docs & sheets (in Library)", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Kavya Rao", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  // Any other page of the account, loaded directly, sends them to Onboarding with the note and a toast: real pages
  // (modules they have and don't have), the account's home, and addresses that aren't pages at all.
  const toast = client.locator("[data-sonner-toast]").filter({ hasText: "Complete your onboarding first to continue." });
  const accountPages = ["", "dashboard", "contacts", "dashboard/project", "conversations", "settings", "profile", "help", "help/getting-started", "dashboard/contacts", "no-such-page/deeper", "media/x", "docs", "sheets", "project-studio"];
  // My profile, its sections and the person's own connections (calendars, Zoom, Google) wait too.
  const profilePages = ["/account", "/account/calendar", "/account/apps", "/account/security", "/account/notifications", "/account/email", "/account/signature", "/api/zoom/connect", "/api/google-calendar/connect", "/api/calendar-oauth/google/start?for=me"];
  for (const path of [...accountPages.map((p) => `/s/${sub}/${p}`), ...profilePages]) {
    await client.goto(path);
    await client.waitForURL(new RegExp(`/s/${sub}/dashboard/onboarding\\?locked=1$`));
    await expect(client.getByText("Page not found")).toHaveCount(0);
  }
  await expect(toast).toBeVisible();
  const note = client.getByTestId("onboarding-lock-note");
  await expect(note).toContainText("Complete your onboarding first to continue.");
  await expect(client.getByTestId("onboarding-lock-progress")).toHaveText(/^\d+ of \d+ onboarding tasks? done\.$/);
  await expect(client.getByRole("heading", { name: "Your details" }).first()).toBeVisible();
  // The menu: Onboarding first, the rest with a lock, no Dashboard; a locked item opens Onboarding again.
  const menu = client.locator("[data-nav-item]");
  await expect(menu.filter({ hasText: "Onboarding" })).toHaveCount(1);
  await expect(menu.filter({ hasText: /^Dashboard$/ })).toHaveCount(0);
  const contacts = menu.filter({ hasText: "Contacts" });
  await expect(contacts.getByLabel("(locked until onboarding is complete)")).toBeVisible();
  // The user menu: My profile and Help locked like the rest; Sign out, the theme and Install app still there.
  await client.getByRole("button", { name: /Kavya Rao/ }).first().click();
  const profileItem = client.getByRole("menuitem", { name: /My profile/ });
  await expect(profileItem.getByLabel("(locked until onboarding is complete)")).toBeVisible();
  await expect(client.getByRole("menuitem", { name: /^Help/ }).getByLabel("(locked until onboarding is complete)")).toBeVisible();
  await expect(client.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await expect(client.getByRole("menuitem", { name: /Install app/ })).toBeVisible();
  await client.getByRole("menuitem", { name: /Dark/ }).click();
  await expect(client.locator("html")).toHaveAttribute("data-theme", "dark");
  await client.getByRole("button", { name: /Kavya Rao/ }).first().click();
  await client.getByRole("menuitem", { name: /My profile/ }).click();
  await client.waitForURL(/\?locked=1$/);
  await expect(toast).toBeVisible();

  // Opened plainly the note still says the app is locked (no toast); a locked menu item shows the toast again.
  await client.goto(`/s/${sub}/dashboard/onboarding`);
  await expect(note).toHaveCount(1);
  await expect(note).toContainText("Complete your onboarding first to continue.");
  await expect(toast).toHaveCount(0);
  await contacts.click();
  await client.waitForURL(/\?locked=1$/);
  await expect(toast).toBeVisible();
  await expect(note).toContainText("Complete your onboarding first to continue.");

  // Team Chat and the Library have no lock. The Library opens in 02 Client Assets, with what to upload, and without
  // what leads to locked pages (Generate images, new docs and sheets).
  await expect(menu.filter({ hasText: "Team Chat" }).getByLabel("(locked until onboarding is complete)")).toHaveCount(0);
  const library = menu.filter({ hasText: "Library" });
  await expect(library.getByLabel("(locked until onboarding is complete)")).toHaveCount(0);
  await library.click();
  await client.waitForURL(new RegExp(`/s/${sub}/media$`));
  await expect(client.getByTestId("library-onboarding-hint")).toHaveText("Upload your logo, coach images, testimonials, case studies, screenshots, or audio here under 02 Client Assets.");
  await expect(client.getByRole("navigation", { name: "Library folders" }).getByRole("link", { name: "02 Client Assets" })).toHaveAttribute("aria-current", "page");
  await expect(client.getByRole("button", { name: "New folder" })).toBeVisible();
  await expect(client.getByRole("button", { name: "New file" })).toHaveCount(0);
  await expect(client.getByRole("link", { name: "Generate images" })).toHaveCount(0);
  // A file in Client Assets itself, and one in Logos (its address with ?f= opens too).
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await client.getByLabel("Files to upload").setInputFiles({ name: "screenshot.png", mimeType: "image/png", buffer: png });
  await expect(client.getByRole("button", { name: "Preview screenshot.png" })).toBeVisible();
  const [logos] = await db`select id from media_folders where sub_account_id = ${sub} and system_key = 'client_assets/logos'`;
  await client.goto(`/s/${sub}/media?f=${logos!.id}`);
  await expect(client.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Logos" })).toHaveAttribute("aria-current", "page");
  await client.getByLabel("Files to upload").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png });
  await expect(client.getByRole("button", { name: "Preview logo.png" })).toBeVisible();
  const filed = await db`select a.name, f.system_key from media_assets a join media_folders f on f.id = a.folder_id where a.sub_account_id = ${sub} order by a.name`;
  expect(filed.map((r) => [r.name, r.system_key])).toEqual([["logo.png", "client_assets/logos"], ["screenshot.png", "client_assets"]]);
  // Still held everywhere else.
  await client.goto(`/s/${sub}/contacts`);
  await client.waitForURL(/\?locked=1$/);

  // The team unlocks it by hand: the whole app opens for the client.
  await page.goto(`/s/${sub}/dashboard/onboarding`);
  await page.getByTestId("team-lock-banner").getByRole("button", { name: "Unlock now" }).click();
  await expect(page.getByTestId("team-lock-banner")).toHaveCount(0);
  await client.goto(`/s/${sub}/contacts`);
  await expect(client).toHaveURL(new RegExp(`/s/${sub}/contacts`));
  await client.goto("/account");
  await expect(client).toHaveURL(/\/account$/);
  await client.goto(`/s/${sub}/dashboard/onboarding`);
  await expect(client.getByTestId("onboarding-lock-note")).toHaveCount(0);
  await expect(client.locator("[data-nav-item]").filter({ hasText: /^Dashboard$/ })).toHaveCount(1);
  await ctx.close();
});
