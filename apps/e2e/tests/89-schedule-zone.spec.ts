import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique, chooseTrigger } from "./helpers";

// An account in Los Angeles: times typed into scheduling fields are its wall clock, whatever the browser's zone.
// The browser is in India, as for most of the team, so a field read in the browser's zone would be 13½ hours off.
test.use({ timezoneId: "Asia/Kolkata" });

test("scheduling in the account's time zone: a broadcast for 9 am and a workflow's fixed event time stay what was typed", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Sched");
  const tz = "America/Los_Angeles";
  await db`update sub_accounts set timezone = ${tz} where id = ${subAccountId}`;
  await db`insert into contacts (agency_id, sub_account_id, first_name, email, tags) values (${agencyId}, ${subAccountId}, 'Asha', ${`${unique("asha")}@gmail.com`}, '{vip}')`;

  // Broadcast scheduled for 9:00 am on 15 Jan 2027 in Los Angeles = 17:00 UTC.
  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("New year offer");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const broadcastId = /broadcasts\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Subject").fill("Happy new year, {{contact.first_name}}");
  await page.getByLabel("Message").fill("20% off whitening in January.");
  const include = page.getByLabel("Contacts with any of these tags");
  await include.fill("vip");
  await include.press("Enter");
  await expect(page.locator("p").filter({ hasText: /^1 contact\s*Contacts without an email/ })).toBeVisible();
  await page.getByRole("button", { name: "Send…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(`optional, in ${tz}`)).toBeVisible();
  await dialog.getByLabel(/^Schedule for later/).fill("2027-01-15T09:00");
  await dialog.getByRole("button", { name: "Schedule" }).click();
  await expect.poll(async () => (await db<{ at: Date | null }[]>`select scheduled_at at from broadcasts where id = ${broadcastId}`)[0]!.at?.toISOString() ?? null).toBe("2027-01-15T17:00:00.000Z");
  await page.goto(`/s/${subAccountId}/broadcasts/${broadcastId}`);
  await expect(page.getByText("Scheduled for 15 Jan 2027, 9:00 am")).toBeVisible();

  // A workflow waiting for a fixed event: 7 pm on 15 Jan in Los Angeles = 03:00 UTC on the 16th; the field keeps 7 pm.
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Launch reminder");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;
  await chooseTrigger(page, "Tag added");
  await page.locator("#trig-tag").fill("vip");
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Wait until event time", exact: true }).click();
  // "On the day of" starts on the account's clock.
  await page.getByLabel("Before or after").selectOption("day_of");
  await expect(page.getByLabel("Time zone")).toHaveValue(tz);
  await page.getByLabel("Before or after").selectOption("before");
  await page.getByLabel("Event", { exact: true }).selectOption("date");
  const when = page.getByLabel(/^Event date and time/);
  await when.fill("2027-01-15T19:00");
  await expect(when).toHaveValue("2027-01-15T19:00");
  await expect(page.getByText(`in ${tz}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  const [wf] = await db<{ steps: { type: string; ref: string }[] }[]>`select steps from workflows where id = ${workflowId}`;
  expect(wf!.steps[0]).toMatchObject({ type: "wait_event", ref: "2027-01-16T03:00:00.000Z", timezone: tz });

  await page.reload();
  await page.getByText("Wait until event time").first().click();
  await expect(page.getByLabel(/^Event date and time/)).toHaveValue("2027-01-15T19:00");

  // "On the day of" it: only the date is asked for (the same day in Los Angeles), at the step's own time.
  await page.getByLabel("Before or after").selectOption("day_of");
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue("2027-01-15");
  await page.getByLabel("Date", { exact: true }).fill("2027-06-20");
  await expect(page.getByText("Wait until 09:00 on 20 Jun 2027").first()).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await expect.poll(async () => (await db<{ steps: { ref: string }[] }[]>`select steps from workflows where id = ${workflowId}`)[0]!.steps[0]!.ref).toBe("2027-06-20");
  // Back to "before": a date and time again, on the account's clock.
  await page.getByLabel("Before or after").selectOption("before");
  await expect(page.getByLabel(/^Event date and time/)).toHaveValue("2027-06-20T09:00");
});
