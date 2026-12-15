import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The account switcher at the top of the sidebar (docs/HIERARCHY.md "Account switcher"), with an agency of 500+ client
// accounts: search by name or address, arrow keys and Enter, Escape, "Switch to Agency View", Recent and pins that
// follow the person (saved in their preferences).

const panel = (page: Page) => page.getByTestId("account-switcher");
const accountRows = (page: Page) => panel(page).getByTestId("switcher-accounts").getByRole("option");

async function openSwitcher(page: Page, current: RegExp) {
  await page.getByRole("button", { name: current }).first().click();
  await expect(panel(page)).toBeVisible();
}

test("account switcher: search 500+ accounts by name or address, keyboard, Recent, pins and agency view", async ({ page }) => {
  test.setTimeout(150_000);
  const { agencyId, subAccountId: clinic, email } = await newWorkspace(page, "Switcher");
  // 520 more accounts, every tenth with an address; one to find by part of its name or address.
  await db`insert into sub_accounts (agency_id, name, business_address)
    select ${agencyId}, 'Client ' || lpad(g::text, 3, '0'), case when g % 10 = 0 then g || ' Market Road, Pune' end from generate_series(1, 520) g`;
  const [sunrise] = await db<{ id: string }[]>`insert into sub_accounts (agency_id, name, business_address)
    values (${agencyId}, 'Sunrise Dental Care', ${"44 Lake View\nKochi"}) returning id`;
  const [client400] = await db<{ id: string }[]>`select id from sub_accounts where agency_id = ${agencyId} and name = 'Client 400'`;

  await page.goto(`/s/${clinic}/contacts`);
  await openSwitcher(page, /Switcher Clinic/);
  const search = panel(page).getByRole("combobox", { name: "Search for a sub-account" });
  await expect(search).toBeFocused();
  await expect(panel(page).getByRole("option", { name: /Switch to Agency View/ })).toBeVisible();
  await expect(panel(page).getByText("All accounts (522)")).toBeVisible();

  // Rows draw a page at a time; scrolling to the end draws more.
  await expect(accountRows(page)).toHaveCount(60);
  await panel(page).getByTestId("switcher-accounts").evaluate((el) => el.parentElement!.scrollTo({ top: el.parentElement!.scrollHeight }));
  await expect(accountRows(page)).toHaveCount(120);

  // A few letters of the name, in any case and from the middle, find it; so does part of the address.
  await search.fill("NRISE");
  await expect(accountRows(page)).toHaveCount(1);
  await expect(accountRows(page).first()).toContainText("Sunrise Dental Care");
  await expect(accountRows(page).first()).toContainText("44 Lake View Kochi");
  await search.fill("lake view");
  await expect(accountRows(page)).toHaveCount(1);
  await search.fill("0 market road");
  await expect(accountRows(page)).toHaveCount(52);
  await search.fill("no such client");
  await expect(panel(page).getByText("No accounts match “no such client”")).toBeVisible();
  await expect(accountRows(page)).toHaveCount(0);

  // Escape closes it and gives focus back to the switcher.
  await search.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /Switcher Clinic/ }).first()).toBeFocused();

  // Arrow keys move through the list; a search picks its first match, and Enter opens it.
  await openSwitcher(page, /Switcher Clinic/);
  await expect(panel(page).getByRole("combobox")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(panel(page).getByRole("option", { name: /Switch to Agency View/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  // Next comes Recent: the account open now (opened last).
  await expect(panel(page).getByRole("option", { selected: true })).toContainText("Switcher Clinic");
  await page.keyboard.type("sunrise");
  await expect(accountRows(page).first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await page.waitForURL(new RegExp(`/s/${sunrise!.id}/dashboard`));

  // Opened accounts go to the top of Recent (saved for the person), newest first, the open one checked.
  const recentOf = async () => {
    const [row] = await db<{ recent: string[] | null }[]>`select u.prefs -> 'recentAccounts' as recent from user_preferences u join profiles p on p.id = u.user_id where p.email = ${email.toLowerCase()}`;
    return row?.recent ?? [];
  };
  await expect.poll(recentOf).toEqual([sunrise!.id, clinic]);
  await openSwitcher(page, /Sunrise Dental Care/);
  const recent = panel(page).getByTestId("switcher-recent").getByRole("option");
  await expect(recent).toHaveCount(2);
  await expect(recent.first()).toContainText("Sunrise Dental Care");
  await expect(recent.first()).toContainText("(current)");
  await expect(recent.nth(1)).toContainText("Switcher Clinic");

  // Pin one: it moves to the top of the list, and stays there after a reload (saved for the person).
  await panel(page).getByRole("combobox").fill("client 400");
  await panel(page).getByRole("button", { name: "Pin Client 400" }).click();
  await expect(panel(page).getByRole("button", { name: "Unpin Client 400" })).toHaveAttribute("aria-pressed", "true");
  await panel(page).getByRole("combobox").fill("");
  await expect(accountRows(page).first()).toContainText("Client 400");
  await expect
    .poll(async () => (await db<{ pins: string[] | null }[]>`select u.prefs -> 'accountPins' as pins from user_preferences u join profiles p on p.id = u.user_id where p.email = ${email.toLowerCase()}`)[0]?.pins)
    .toEqual([client400!.id]);
  await page.reload();
  await openSwitcher(page, /Sunrise Dental Care/);
  await expect(accountRows(page).first()).toContainText("Client 400");
  await expect(panel(page).getByRole("button", { name: "Unpin Client 400" })).toBeVisible();

  // Clicking outside closes it; "Switch to Agency View" opens the agency.
  await page.locator("main").click({ position: { x: 600, y: 300 } });
  await expect(panel(page)).toBeHidden();
  await openSwitcher(page, /Sunrise Dental Care/);
  await panel(page).getByRole("option", { name: /Switch to Agency View/ }).click();
  await page.waitForURL(new RegExp(`/agency/${agencyId}$`));
});
