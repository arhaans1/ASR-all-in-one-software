import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("recurring tasks: a weekly task shows its repeat, and marking it done adds next week's", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Repeat");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const [contact] = await db<{ id: string }[]>`insert into contacts ${db({ agency_id: sub!.agency_id as string, sub_account_id: subAccountId, first_name: "Kavya", last_name: "Rao", email: `${unique("kavya")}@gmail.com` })} returning id`;

  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  await page.getByRole("button", { name: "Add task" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Task").fill("Weekly progress call");
  await dialog.getByLabel("Repeat").selectOption({ label: "Every week" });
  // Without a due date it's refused, inline.
  await dialog.getByRole("button", { name: "Add task" }).click();
  await expect(dialog.getByText("A repeating task needs a due date")).toBeVisible();
  await dialog.getByRole("textbox", { name: /^Due/ }).fill("2027-01-04T10:00");
  await dialog.getByRole("button", { name: "Add task" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Repeats every week")).toBeVisible();

  await page.getByLabel("Mark “Weekly progress call” done").click();
  await expect
    .poll(async () => (await db`select due_at from contact_tasks where contact_id = ${contact!.id} and status = 'open'`).map((r) => (r.due_at as Date).toISOString()))
    .toEqual(["2027-01-11T04:30:00.000Z"]);
  await page.reload();
  await expect(page.getByLabel("Mark “Weekly progress call” done")).toHaveCount(1);
  await expect(page.getByLabel("Reopen “Weekly progress call”")).toHaveCount(1);

  // Edit shows the repeat; stopping it means finishing the next one adds nothing.
  await page.getByRole("button", { name: "Edit task" }).first().click();
  const edit = page.getByRole("dialog", { name: "Edit task" });
  await expect(edit.getByLabel("Repeat")).toHaveValue("1:weeks");
  await edit.getByLabel("Repeat").selectOption({ label: "Doesn't repeat" });
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await page.getByLabel("Mark “Weekly progress call” done").click();
  await expect.poll(async () => (await db`select count(*)::int as n from contact_tasks where contact_id = ${contact!.id} and status = 'open'`)[0]!.n).toBe(0);
  expect((await db`select count(*)::int as n from contact_tasks where contact_id = ${contact!.id}`)[0]!.n).toBe(2);
});
