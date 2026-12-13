import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Remove a member (docs/COURSES.md): one confirm removes a student from everything; a block keeps the team (and
// purchases, automations) from giving access back until they're unblocked.
test("Remove member with a block, then unblock", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "RemoveMember");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Rules course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const course = page.url().split("?")[0]!;

  const add = async () => {
    await page.getByLabel("Email").fill("spammer@example.com");
    await page.getByLabel("Send them a sign-in link").uncheck();
    await page.getByRole("button", { name: "Give access" }).click();
  };
  await page.goto(`${course}?tab=students`);
  await page.getByLabel("Name").fill("Spam Bot");
  await add();
  await expect(page.getByRole("link", { name: "Spam Bot" })).toBeVisible();

  await page.getByRole("button", { name: "Remove member: Spam Bot" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("block-member")).toBeChecked();
  await dialog.getByRole("button", { name: "Remove member" }).click();
  await expect(page.getByText(/Removed from 1 course and \d+ communit(y|ies)\. Blocked from rejoining\./)).toBeVisible();
  await expect(page.getByText("access removed")).toBeVisible();
  const blocked = page.getByTestId("blocked-members");
  await expect(blocked.getByRole("link", { name: "Spam Bot" })).toBeVisible();

  // The team can't add them back while they're blocked.
  await add();
  await expect(page.getByText("This person is blocked from your courses and community. Unblock them on their contact page first.")).toBeVisible();

  // The contact page shows the block and the note.
  await blocked.getByRole("link", { name: "Spam Bot" }).click();
  await expect(page.getByTestId("member-blocked")).toBeVisible();
  await expect(page.getByText(/Removed from courses and community: 1 course/).first()).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("member-blocked").getByRole("button", { name: "Unblock Spam Bot" }).click();
  await expect(page.getByTestId("member-blocked")).toHaveCount(0);

  // Unblocked: they can be given access again.
  await page.goto(`${course}?tab=students`);
  await expect(page.getByTestId("blocked-members")).toHaveCount(0);
  await add();
  await expect(page.getByText("access removed")).toHaveCount(0);
});
