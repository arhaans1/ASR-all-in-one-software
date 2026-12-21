import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/ONBOARDING-REVAMP.md "Files from the Library": the team puts the client's logo, photos and testimonials straight
// into the Library (not through the onboarding form). They show under "Your files" and tick the client's onboarding
// steps on the next read, so the Project overview opens without a re-upload; an archived file leaves no stale preview.
test("library files: a logo, photos and testimonials put straight into the Library complete the onboarding file steps", async ({ page }) => {
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "LibFiles");
  const [project] = await db<{ id: string }[]>`select id from projects where sub_account_id = ${sub} order by created_at desc limit 1`;
  expect(project).toBeTruthy();
  const uploadSteps = async () =>
    (await db<{ task_key: string }[]>`select task_key from project_tasks where project_id = ${project!.id} and done and task_key like 'upload\\_%' order by task_key`).map((r) => r.task_key);
  expect(await uploadSteps()).toEqual([]);

  // As the Library would store them: a logo by its category, a photo in a folder inside "Coach Images", a case study.
  const [coach] = await db<{ id: string }[]>`insert into media_folders (agency_id, sub_account_id, name) values (${agencyId}, ${sub}, 'Coach Images') returning id`;
  const [shoot] = await db<{ id: string }[]>`insert into media_folders (agency_id, sub_account_id, parent_id, name) values (${agencyId}, ${sub}, ${coach!.id}, 'Studio shoot') returning id`;
  const file = (folder: string) => `${sub}/${folder}/${crypto.randomUUID()}.png`;
  const [logo] = await db<{ id: string }[]>`insert into media_assets (agency_id, sub_account_id, folder, name, path, mime, size_bytes)
    values (${agencyId}, ${sub}, 'brand', 'Brand logo.png', ${file("brand")}, 'image/png', 2048) returning id`;
  await db`insert into media_assets (agency_id, sub_account_id, folder, folder_id, name, path, mime, size_bytes)
    values (${agencyId}, ${sub}, 'other', ${shoot!.id}, 'Portrait.png', ${file("other")}, 'image/png', 2048)`;
  await db`insert into media_assets (agency_id, sub_account_id, folder, name, path, mime, size_bytes)
    values (${agencyId}, ${sub}, 'case_studies', 'Before and after.png', ${file("case_studies")}, 'image/png', 2048)`;

  // The Project overview catches the steps up: three of seven done, and none of the file steps missing any more.
  await page.goto(`/s/${sub}/dashboard/project`);
  const note = page.getByTestId("client-lock-note");
  await expect(note).toContainText("It unlocks for them when onboarding is done (3/7).");
  const missing = note.getByRole("list", { name: "Still missing" });
  await expect(missing.getByRole("listitem")).toHaveCount(4);
  await expect(missing).not.toContainText("Upload your logo");
  await expect(missing).not.toContainText("Upload your photos");
  await expect(missing).not.toContainText("Upload testimonials");
  expect(await uploadSteps()).toEqual(["upload_images", "upload_logo", "upload_testimonials"]);

  // The onboarding form's "Your files" shows them, marked as added in the Library (no remove button there).
  await page.goto(`/s/${sub}/dashboard/onboarding?step=files`);
  const files = page.locator("#uploads").locator("xpath=..");
  await expect(files.getByRole("heading", { name: "Your files" })).toBeVisible();
  await expect(files.getByText("3/3")).toBeVisible();
  await expect(files.getByText("In your Library")).toHaveCount(3);
  await expect(files.getByRole("button", { name: /^Remove / })).toHaveCount(0);

  // Archived in the Library: gone from "Your files" at once; the step the read ticked stays ticked.
  await db`update media_assets set deleted_at = now() where id = ${logo!.id}`;
  await page.reload();
  await expect(files.getByText("2/3")).toBeVisible();
  await expect(files.getByRole("img", { name: "Brand logo.png" })).toHaveCount(0);
  expect(await uploadSteps()).toEqual(["upload_images", "upload_logo", "upload_testimonials"]);
});
