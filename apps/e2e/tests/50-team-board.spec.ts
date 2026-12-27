import { expect, test } from "@playwright/test";
import { newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("team board: add a task for a client, move it, put one on a colleague's board, they hand it back, delete with a confirm", async ({ page, browser }) => {
  const { agencyId } = await newWorkspace(page, "Board");

  // Kiran joins the agency as an admin (role "staff").
  const email = `${unique("kiran")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const kiran = await ctx.newPage();
  await signUp(kiran, "Kiran Rao", email);
  await kiran.goto(new URL((await linkIn())!).pathname);
  await kiran.getByRole("button", { name: "Accept invitation" }).click();
  await kiran.waitForURL((u) => !u.pathname.startsWith("/invite"));

  // The owner adds a task for the clinic, due today: it isn't flagged as overdue.
  await page.goto(`/agency/${agencyId}/board`);
  await expect(page.getByRole("heading", { name: "My board" })).toBeVisible();
  await page.getByRole("button", { name: "Add task" }).click();
  let dlg = page.getByRole("dialog");
  await dlg.getByLabel("Task", { exact: true }).fill("Edit the VSL script");
  await dlg.getByLabel("Client").selectOption({ label: "Board Clinic" });
  const today = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  await dlg.getByLabel("Due").fill(today);
  await dlg.getByRole("button", { name: "Add task" }).click();
  await expect(dlg).toBeHidden();
  const todo = page.getByRole("region", { name: "To do" });
  const doing = page.getByRole("region", { name: "Doing" });
  const card = page.getByRole("button", { name: /Edit the VSL script/ });
  await expect(todo.getByRole("button", { name: /Edit the VSL script/ })).toContainText("Board Clinic");
  await expect(card.locator(".text-danger")).toHaveCount(0);

  // Moved to Doing from the dialog (the keyboard way); it stays there after a reload.
  await card.click();
  dlg = page.getByRole("dialog");
  await expect(dlg.getByLabel("Status")).toHaveValue("todo");
  await dlg.getByLabel("Status").selectOption({ label: "Doing" });
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(doing.getByRole("button", { name: /Edit the VSL script/ })).toBeVisible();
  await page.reload();
  await expect(doing.getByRole("button", { name: /Edit the VSL script/ })).toBeVisible();
  await expect(todo.getByRole("button")).toHaveCount(0);

  // A task put straight on Kiran's board: it isn't on the owner's.
  await page.getByRole("button", { name: "Add task" }).click();
  dlg = page.getByRole("dialog");
  await dlg.getByLabel("Task", { exact: true }).fill("Draft the ad copy");
  await dlg.getByLabel("Put it on").selectOption({ label: "Kiran Rao" });
  await dlg.getByRole("button", { name: "Add task" }).click();
  await expect(page.getByText("Added to Kiran Rao's board.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Draft the ad copy/ })).toHaveCount(0);

  // Kiran sees it, from the owner. Staff can't look at other boards.
  await kiran.goto(`/agency/${agencyId}/board`);
  await expect(kiran.getByRole("heading", { name: "My board" })).toBeVisible();
  await expect(kiran.getByLabel("Whose board")).toHaveCount(0);
  const kCard = kiran.getByRole("region", { name: "To do" }).getByRole("button", { name: /Draft the ad copy/ });
  await expect(kCard).toContainText("from Board Owner");
  await expect(kiran.getByRole("button", { name: /Edit the VSL script/ })).toHaveCount(0);
  const [owner] = await page.getByLabel("Whose board").locator("option", { hasText: "(me)" }).evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  await kiran.goto(`/agency/${agencyId}/board?user=${owner}`);
  await expect(kiran.getByRole("heading", { name: "My board" })).toBeVisible();
  await expect(kiran.getByRole("button", { name: /Edit the VSL script/ })).toHaveCount(0);

  // Kiran hands it back to the owner.
  await kCard.click();
  const kd = kiran.getByRole("dialog");
  await kd.getByLabel("Board", { exact: true }).selectOption({ label: "Board Owner" });
  await expect(kd.getByText("It moves to their board when you save.")).toBeVisible();
  await kd.getByRole("button", { name: "Save" }).click();
  await expect(kiran.getByText("Handed to Board Owner.")).toBeVisible();
  await expect(kiran.getByRole("button", { name: /Draft the ad copy/ })).toHaveCount(0);

  // The owner has it now; they can look at Kiran's (now empty) board.
  await page.reload();
  await expect(todo.getByRole("button", { name: /Draft the ad copy/ })).toBeVisible();
  await page.getByLabel("Whose board").selectOption({ label: "Kiran Rao" });
  await expect(page.getByRole("heading", { name: "Kiran Rao's board" })).toBeVisible();
  await expect(page.getByRole("region", { name: "To do" }).getByRole("button")).toHaveCount(0);
  await page.getByLabel("Whose board").selectOption({ label: "Board Owner (me)" });
  await expect(page.getByRole("heading", { name: "My board" })).toBeVisible();

  // Delete asks first: Cancel keeps it, OK removes it.
  await page.getByRole("button", { name: /Draft the ad copy/ }).click();
  dlg = page.getByRole("dialog");
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Delete the task “Draft the ad copy”?");
    void d.dismiss();
  });
  await dlg.getByRole("button", { name: "Delete" }).click();
  await expect(dlg).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await dlg.getByRole("button", { name: "Delete" }).click();
  await expect(dlg).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button", { name: /Draft the ad copy/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Edit the VSL script/ })).toBeVisible();
  await ctx.close();
});
