import { expect, test } from "@playwright/test";
import { db, newWorkspace, uniquePhone } from "./helpers";

// My profile (/account): the short profile menu opens one page with sections for everything that belongs to the
// person (docs/ARCHITECTURE.md "My profile").
test("My profile: short menu, profile details, email with mailboxes, password and other devices", async ({ page, browser }) => {
  const { email, subAccountId } = await newWorkspace(page, "MyProf");
  const [me] = await db<{ id: string }[]>`select id from profiles where email = lower(${email})`;

  // The profile menu is short: My profile, Help, install, theme and sign out; the old one-off links are gone.
  await page.goto(`/s/${subAccountId}`);
  await page.getByRole("button", { name: /MyProf Owner/ }).first().click();
  await expect(page.getByRole("menuitem", { name: "Help" })).toHaveAttribute("href", `/s/${subAccountId}/help`);
  for (const gone of ["Email signature", "Two-step sign-in", "Your calendar", "Connected AI apps"]) await expect(page.getByRole("menuitem", { name: gone })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "My profile" }).click();
  await expect(page).toHaveURL(/\/account$/);
  // The client account they came from is first in the menu, to go back to.
  await expect(page.getByRole("link", { name: /^Back to / }).first()).toHaveAttribute("href", `/s/${subAccountId}`);
  await expect(page.getByRole("heading", { name: "My profile", level: 1 })).toBeVisible();
  const sections = page.getByRole("navigation", { name: "My profile" });
  for (const s of ["Profile", "Email", "Calendar", "Notifications", "Sign-in & security", "Connected AI apps"]) await expect(sections.getByRole("link", { name: s })).toBeVisible();

  // Profile: a time zone it doesn't know is refused; name, phone and time zone are saved for this person only.
  await page.getByLabel("Full name").fill("Meera Iyer");
  const phone = uniquePhone();
  await page.getByLabel("Phone number").fill(phone.slice(3)); // India is the country it starts with
  await page.getByLabel("Your time zone").fill("Mars/Base");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Pick a time zone from the list")).toBeVisible();
  await page.getByLabel("Your time zone").fill("Asia/Dubai");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();
  const [saved] = await db<{ full_name: string; prefs: Record<string, unknown> }[]>`
    select p.full_name, u.prefs from profiles p join user_preferences u on u.user_id = p.id where p.id = ${me!.id}`;
  expect(saved!.full_name).toBe("Meera Iyer");
  expect(saved!.prefs).toMatchObject({ phone, timeZone: "Asia/Dubai" });
  expect((await db`select phone from login_phones where user_id = ${me!.id}`)[0]?.phone).toBe(phone);
  await expect(page.getByRole("button", { name: /Meera Iyer/ }).first()).toBeVisible();

  // Email: the signature and the account's mailbox (none yet: built-in email) in one place.
  await sections.getByRole("link", { name: "Email" }).click();
  await expect(page).toHaveURL(/\/account\/email$/);
  await expect(page.getByRole("heading", { name: "Your email signature" })).toBeVisible();
  const mailboxes = page.getByTestId("my-mailboxes");
  await expect(mailboxes).toContainText("MyProf Clinic");
  await expect(mailboxes).toContainText("No mailbox connected");
  await expect(mailboxes.getByRole("link", { name: "Connect mailbox for MyProf Clinic" })).toHaveAttribute("href", `/s/${subAccountId}/conversations/channels?tab=email`);

  // Sign-in & security: a new password, then signing out other devices.
  await sections.getByRole("link", { name: "Sign-in & security" }).click();
  await expect(page).toHaveURL(/\/account\/security$/);
  const password = page.getByTestId("password-card");
  await password.getByLabel("New password").fill("my-new-pass-42");
  await password.getByLabel("Type it again").fill("my-new-pass-4");
  await password.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText("The two passwords don't match")).toBeVisible();
  await password.getByLabel("Type it again").fill("my-new-pass-42");
  await password.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText("Password saved.")).toBeVisible();

  const fresh = await (await browser.newContext()).newPage();
  await fresh.goto("/login?method=password");
  await fresh.getByLabel("Email").fill(email);
  await fresh.getByLabel("Password").fill("my-new-pass-42");
  await fresh.getByRole("button", { name: "Sign in" }).click();
  await expect(fresh).not.toHaveURL(/\/login/);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Sign out other devices" }).click();
  await expect(page.getByText("Signed out everywhere else.")).toBeVisible();
});
