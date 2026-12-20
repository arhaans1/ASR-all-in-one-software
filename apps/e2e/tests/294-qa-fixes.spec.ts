import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Fixes from the 20 Dec 2026 end-to-end report: new forms start paused, a course's group can go with it, Project Studio
// drafts can be deleted, and the deal drawer asks before throwing away edits.
test("new forms start paused; deleting a course can take its group; Project Studio drafts can be deleted", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "QaFix");

  // A new form takes no answers until it's turned on.
  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Form name").fill("Quiet form");
  await expect(dialog.getByLabel("Accept responses right away")).not.toBeChecked();
  await dialog.getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const [form] = await db`select status from forms where sub_account_id = ${subAccountId} and name = 'Quiet form'`;
  expect(form!.status).toBe("paused");
  await expect(page.getByRole("button", { name: "Start accepting" })).toBeVisible();

  // A course comes with a discussion group; deleting the course can delete it too.
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Short course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const [group] = await db`select id from communities where course_id = ${courseId}`;
  expect(group).toBeTruthy();
  await page.goto(`${page.url().split("?")[0]}?tab=settings`);
  await page.getByLabel(/Also delete its group/).check();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete course" }).click();
  await page.waitForURL((u) => !u.pathname.includes(courseId));
  expect(await db`select 1 from communities where id = ${group!.id}`).toHaveLength(0);

  // A Project Studio draft can be deleted from its page.
  await page.goto(`/s/${subAccountId}/project-studio`);
  await page.getByRole("button", { name: "New draft" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Throwaway draft");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/project-studio\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete draft" }).click();
  await page.waitForURL(/project-studio$/);
  await expect(page.getByText("Draft deleted.")).toBeVisible();
  expect(await db`select 1 from studio_items where sub_account_id = ${subAccountId} and title = 'Throwaway draft'`).toHaveLength(0);
});

test("the deal drawer asks before throwing away changes", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "QaDeal");
  await db`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Meera', 'meera@e2e.test')`;
  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("button", { name: "Add deal" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Deal name").fill("Whitening");
  await dialog.getByLabel("Contact").selectOption({ label: "Meera" });
  await dialog.getByRole("button", { name: /Add deal|Create|Save/ }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: /^Whitening, .*Open deal$/ }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Deal name").fill("Whitening plus");
  // Escape with an edit: the browser asks; "Cancel" keeps the drawer and the edit.
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Discard your changes");
    void d.dismiss();
  });
  await page.keyboard.press("Escape");
  await expect(dialog.getByLabel("Deal name")).toHaveValue("Whitening plus");
  // "OK" throws the edit away.
  page.once("dialog", (d) => void d.accept());
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const [deal] = await db`select title from opportunities where sub_account_id = ${subAccountId}`;
  expect(deal!.title).toBe("Whitening");

  // No edits: it closes without asking.
  await page.getByRole("button", { name: /^Whitening, .*Open deal$/ }).click();
  page.once("dialog", () => {
    throw new Error("asked without edits");
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
});
