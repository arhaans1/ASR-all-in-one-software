import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The contact page's top bar and keys (docs/CONTACTS.md "Contact page"): opened from a filtered list it shows
// "2 of 3 in filtered contacts" with previous / next and J / K, steps past the page the list showed by loading the
// next ids, and ‹ Contacts (or G then L) goes back to that same view. Opened directly there are no arrows. The
// shortcuts open the composer's tabs, "/" searches fields, "?" lists them. Custom-field groups save themselves, with
// Undo, and have no Save button.
test("contact record: list position, previous / next, shortcuts and custom fields that save themselves", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Record nav");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const add = async (first: string, minutesAgo: number, tags: string[]) => {
    const [row] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: first, last_name: "Nav", email: `${first.toLowerCase()}.nav@e2e.test`, tags })}
      returning id`;
    await db`update contacts set created_at = now() - make_interval(mins => ${minutesAgo}) where id = ${row!.id}`;
    return row!.id;
  };
  // Newest first: Asha, Bina, Chitra. Dev isn't in the filtered list.
  const asha = await add("Asha", 1, ["navtest"]);
  const bina = await add("Bina", 2, ["navtest"]);
  const chitra = await add("Chitra", 3, ["navtest"]);
  await add("Dev", 4, []);
  const [group] = await db<{ id: string }[]>`insert into custom_field_groups (agency_id, sub_account_id, name, position) values (${agencyId}, ${subAccountId}, 'Qualification answers', 0) returning id`;
  await db`insert into custom_field_definitions (agency_id, sub_account_id, object, key, label, type, options, group_id, position) values
    (${agencyId}, ${subAccountId}, 'contact', 'q_budget', 'Budget', 'select', ${["Under ₹25k", "₹25k–₹1L"]}, ${group!.id}, 0),
    (${agencyId}, ${subAccountId}, 'contact', 'q_challenge', 'Biggest challenge', 'text', '{}', ${group!.id}, 1)`;
  const record = (id: string) => new RegExp(`/contacts/${id}(\\?|$)`);

  // From the filtered list to the second contact.
  await page.goto(`/s/${subAccountId}/contacts?tag=navtest`);
  await page.getByRole("link", { name: "Bina Nav", exact: true }).click();
  await expect(page).toHaveURL(record(bina));
  const nav = page.getByTestId("record-nav");
  await expect(nav.getByTestId("list-position")).toHaveText("2 of 3 in filtered contacts");
  await expect(nav.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Bina Nav");

  // J / K and the arrows.
  await page.keyboard.press("j");
  await expect(page).toHaveURL(record(chitra));
  await expect(nav.getByTestId("list-position")).toHaveText("3 of 3 in filtered contacts");
  await expect(nav.getByRole("button", { name: "Next contact (J)" })).toBeDisabled();
  await page.keyboard.press("k");
  await expect(page).toHaveURL(record(bina));
  await nav.getByRole("button", { name: "Previous contact (K)" }).click();
  await expect(page).toHaveURL(record(asha));
  await expect(nav.getByRole("button", { name: "Previous contact (K)" })).toBeDisabled();

  // Past the ids the list showed: the next ones load, in the list's order.
  await page.evaluate((key) => {
    const ctx = JSON.parse(window.sessionStorage.getItem(key)!);
    window.sessionStorage.setItem(key, JSON.stringify({ ...ctx, ids: ctx.ids.slice(0, 1) }));
  }, `asr:contacts-list:${subAccountId}`);
  await page.reload();
  await expect(nav.getByTestId("list-position")).toHaveText("1 of 3 in filtered contacts");
  await page.keyboard.press("j");
  await expect(page).toHaveURL(record(bina));
  await page.keyboard.press("j");
  await expect(page).toHaveURL(record(chitra));

  // Shortcuts: never while typing; N / T / C open the composer's tabs, Esc leaves it, / searches fields, ? lists them.
  const composer = page.getByTestId("composer");
  await page.keyboard.press("t");
  await expect(composer.getByRole("tab", { name: "Task" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  await expect(composer.getByRole("tab", { name: "Log call" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  await expect(composer.getByRole("tab", { name: "Note" })).toHaveAttribute("aria-selected", "true");
  await expect(composer.getByLabel("New note")).toBeFocused();
  await page.keyboard.type("jk");
  await expect(page).toHaveURL(record(chitra));
  await expect(composer.getByLabel("New note")).toHaveValue("jk");
  await composer.getByLabel("New note").fill("");
  await page.keyboard.press("Escape");
  await expect(composer.getByLabel("New note")).not.toBeFocused();
  await page.keyboard.press("/");
  await expect(page.locator('[data-zone="about"]').getByLabel("Search fields")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByTestId("shortcuts")).toContainText("Back to the list");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  // Custom fields save themselves: a choice at once, a typed answer on Enter; Undo puts the group back.
  const about = page.locator('[data-zone="about"]');
  const section = about.locator('[data-section="Qualification answers"]');
  await section.getByRole("button", { name: "Qualification answers" }).click();
  await expect(section.getByRole("button", { name: "Save" })).toHaveCount(0);
  const fields = async () => (await db<{ custom_fields: Record<string, unknown> }[]>`select custom_fields from contacts where id = ${chitra}`)[0]!.custom_fields;
  await section.getByLabel("Budget").selectOption("₹25k–₹1L");
  await expect(page.getByText("Qualification answers saved.")).toBeVisible();
  await expect.poll(async () => (await fields()).q_budget).toBe("₹25k–₹1L");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Qualification answers: change undone.")).toBeVisible();
  await expect.poll(async () => (await fields()).q_budget ?? "").toBe("");
  await expect(section.getByLabel("Budget")).toHaveValue("");
  const challenge = section.getByLabel("Biggest challenge");
  await challenge.fill("Leads that never pay");
  await challenge.press("Enter");
  await expect.poll(async () => (await fields()).q_challenge).toBe("Leads that never pay");
  await expect(about.getByTestId("autosave-state")).toContainText("Auto-saved");

  // G then L: back to the list view it came from.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("g");
  await page.keyboard.press("l");
  await expect(page).toHaveURL(/\/contacts\?tag=navtest$/);

  // Opened directly in a new tab: no list position or arrows, and ‹ Contacts is the whole list.
  const other = await page.context().newPage();
  await other.goto(`/s/${subAccountId}/contacts/${bina}`);
  const otherNav = other.getByTestId("record-nav");
  await expect(otherNav.getByTestId("back-to-list")).toHaveAttribute("href", `/s/${subAccountId}/contacts`);
  await expect(otherNav.getByTestId("list-position")).toHaveCount(0);
  await expect(otherNav.getByRole("button", { name: "Next contact (J)" })).toHaveCount(0);
  await other.close();
});
