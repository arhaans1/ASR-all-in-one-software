import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

// docs/CONVERSATIONS.md "A/B test": two subject lines on half the audience, the winner to the rest.
test("broadcasts: A/B test two subject lines, the one opened more goes to everyone else", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "BcAb");
  const u = unique("bcab");
  for (const first of ["Asha", "Ravi", "Kiran", "Meena"]) {
    await db`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, ${first}, ${`${first.toLowerCase()}.${u}@gmail.com`})`;
  }

  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Offer test");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const id = /broadcasts\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Subject", { exact: true }).fill("Version A: the Diwali offer");
  await page.getByLabel("Message", { exact: true }).fill("Hi {{contact.first_name}}, 20% off this week.");
  await page.getByLabel("Test a second version").check();
  await expect(page.getByRole("button", { name: "Send…" })).toBeDisabled(); // subject B is needed
  await page.getByLabel("Subject B").fill("Version B: {{contact.first_name}}, 20% off ends Sunday");
  await page.getByLabel("Test on").selectOption("50");
  await expect(page.locator("[data-broadcast-ab]")).toContainText("25% get version A and 25% version B");
  await page.getByRole("button", { name: "Send…" }).click();
  await expect(page.getByRole("dialog")).toContainText("50% get version A or B first");
  await page.getByRole("dialog").getByRole("button", { name: "Send now" }).click();

  const sent = async () => (await sentTo("ses")).map((r) => JSON.stringify(r.body)).filter((b) => b.includes(u));
  await eventually(async () => {
    await tick();
    return (await sent()).length === 2 || undefined;
  }, "the two test emails");
  expect((await sent()).filter((b) => b.includes("Version A")).length).toBe(1);
  expect((await sent()).filter((b) => b.includes("Version B")).length).toBe(1);

  await page.reload();
  await expect(page.locator("[data-broadcast-ab-results]")).toContainText("2 contacts wait for it");

  // B's email was opened (as the email service would report), and the wait is over.
  await db`update messages m set opened_at = now() from broadcast_recipients r where r.broadcast_id = ${id} and r.variant = 'b' and m.id = r.message_id`;
  await db`update broadcasts set ab_decide_at = now() - interval '1 minute' where id = ${id}`;
  await eventually(async () => {
    await tick();
    return (await sent()).length === 4 || undefined;
  }, "the winner to everyone else");
  expect((await sent()).filter((b) => b.includes("Version B")).length).toBe(3);
  await expect.poll(async () => (await db`select status, ab_winner from broadcasts where id = ${id}`)[0], { timeout: 20_000 }).toEqual({ status: "sent", ab_winner: "b" });

  await page.reload();
  const results = page.locator("[data-broadcast-ab-results]");
  await expect(results).toContainText("Version B won and went to everyone else.");
  await expect(results).toContainText("1 sent · 100% opened");
});
