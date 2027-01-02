import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";
import { layoutProblems } from "./layout-problems";

// docs/PUSH.md "Notification settings": the agency's defaults for an account, the account's for its team, each person's own.
test("notification settings: agency, account and personal, on a phone and in the dark", async ({ page }) => {
  const { email, agencyId, subAccountId: sub } = await newWorkspace(page, "Nset");
  const [me] = await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
  await db`insert into sub_account_members (sub_account_id, agency_id, user_id, role) values (${sub}, ${agencyId}, ${me!.id}, 'admin') on conflict do nothing`;
  const row = (key: string) => page.locator(`[data-notification-type="${key}"]`);
  const box = (key: string, channel: "Push" | "Email" | "In app") => row(key).getByRole("checkbox", { name: new RegExp(`: ${channel}$`) });
  const addAlert = () => db<{ email: boolean; in_app: boolean; pushed_at: Date | null }[]>`
    insert into team_notifications (agency_id, sub_account_id, user_id, kind, title, body) values (${agencyId}, ${sub}, ${me!.id}, 'note_mention', 'E2E mention', 'B')
    returning email, in_app, pushed_at`;

  // The agency turns emails about note mentions off for this account.
  await page.goto(`/agency/${agencyId}/settings`);
  await page.locator("#notifications").getByRole("link", { name: "Set defaults" }).click();
  await expect(page.getByRole("heading", { name: "Client notifications" })).toBeVisible();
  await page.getByLabel("Account", { exact: true }).selectOption(sub);
  await expect(page).toHaveURL(new RegExp(`account=${sub}`));
  await expect(box("note_mention", "Email")).toBeChecked();
  await box("note_mention", "Email").uncheck();
  await page.getByRole("button", { name: "Save defaults" }).click();
  await expect(page.getByText("Defaults saved for this account.")).toBeVisible();

  // The account sees them and turns push off too.
  await page.goto(`/s/${sub}/settings/notifications`);
  await expect(box("note_mention", "Email")).not.toBeChecked();
  await expect(box("doc_mention", "Email")).toBeChecked();
  await box("note_mention", "Push").uncheck();
  await page.getByRole("button", { name: "Save defaults" }).click();
  await expect(page.getByText("Your team's defaults are saved.")).toBeVisible();
  const [first] = await addAlert();
  expect(first).toMatchObject({ email: false, in_app: true });
  expect(first!.pushed_at).not.toBeNull();

  // The person, on a phone in the dark: their own choice wins, and nothing is cut off or scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  for (const url of ["/account/notifications", `/s/${sub}/settings/notifications`, `/agency/${agencyId}/settings/notifications`]) {
    await page.goto(url);
    await expect(row("note_mention")).toBeVisible();
    expect(await layoutProblems(page), url).toEqual([]);
  }
  await page.goto("/account/notifications");
  await expect(box("note_mention", "Push")).not.toBeChecked();
  await box("note_mention", "Push").check();
  await box("note_mention", "In app").uncheck();
  await page.getByRole("button", { name: "Save notifications" }).click();
  await expect(page.getByText("Notification settings saved.")).toBeVisible();
  const saved = await db`select type, push, email, in_app from notification_preferences where user_id = ${me!.id}`;
  expect([...saved]).toEqual([{ type: "note_mention", push: true, email: null, in_app: false }]);
  expect((await addAlert())[0]).toMatchObject({ email: false, in_app: false, pushed_at: null });
  await page.goto(`/s/${sub}/contacts`);
  await expect(page.getByRole("alert").filter({ hasText: "E2E mention" })).toHaveCount(1); // only the one from before

  // Back to the account's defaults.
  await page.goto("/account/notifications");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Use defaults" }).click();
  await expect(page.getByText("You follow your account's defaults again.")).toBeVisible();
  await expect(box("note_mention", "Push")).not.toBeChecked();
  await expect(box("note_mention", "In app")).toBeChecked();
});
