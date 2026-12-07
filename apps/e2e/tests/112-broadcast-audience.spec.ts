import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

// docs/CONVERSATIONS.md "Broadcasts": send to a smart list, then resend to the people who didn't open it.
test("broadcasts: send to a smart list, then resend to non-openers with a new subject", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "BcList");
  const u = unique("bcl");
  const mail = (name: string) => `${name}.${u}@gmail.com`;
  for (const [first, tags] of [["Asha", ["webinar"]], ["Ravi", ["webinar"]], ["Kiran", []]] as const) {
    await db`insert into contacts (agency_id, sub_account_id, first_name, email, tags) values (${agencyId}, ${subAccountId}, ${first}, ${mail(first.toLowerCase())}, ${[...tags]})`;
  }
  await db`insert into contact_smart_lists (agency_id, sub_account_id, name, filter) values (${agencyId}, ${subAccountId}, 'Webinar leads', ${db.json({ tagsAny: ["webinar"] })})`;

  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Replay");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const firstId = /broadcasts\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Subject").fill("Your replay, {{contact.first_name}}");
  await page.getByLabel("Message").fill("Hi {{contact.first_name}}, the replay is up.");
  await page.getByLabel("Smart list").selectOption({ label: "Webinar leads" });
  await expect(page.locator("p").filter({ hasText: /^2 contacts/ })).toBeVisible();
  await expect(page.getByLabel("Only those with any of these tags")).toBeVisible();
  await page.getByRole("button", { name: "Send…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send now" }).click();

  const sent = async () => (await sentTo("ses")).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/")).filter((b) => b.includes(u));
  await eventually(async () => {
    await tick();
    return (await sent()).length === 2 || undefined;
  }, "two replay emails");
  expect((await sent()).some((b) => b.includes(mail("kiran")))).toBe(false);
  await expect.poll(async () => (await db`select status from broadcasts where id = ${firstId}`)[0]!.status, { timeout: 20_000 }).toBe("sent");

  // Asha opened it (as the email service would report).
  await db`update messages m set opened_at = now() from broadcast_recipients r join contacts c on c.id = r.contact_id
    where r.broadcast_id = ${firstId} and m.id = r.message_id and c.first_name = 'Asha'`;

  await page.reload();
  await page.locator("[data-broadcast-resend-card]").getByRole("button", { name: "Resend to non-openers" }).click();
  await page.waitForURL((url) => /broadcasts\/[0-9a-f-]{36}/.test(url.pathname) && !url.pathname.endsWith(firstId));
  await expect(page.getByLabel("Broadcast name")).toHaveValue("Replay (resend: didn't open)");
  await expect(page.getByLabel("Resend to")).toHaveValue("not_opened");
  await expect(page.locator("p").filter({ hasText: /^1 contact(?!s)/ })).toBeVisible();
  await page.getByLabel("Subject").fill("Did you miss it, {{contact.first_name}}?");
  await page.getByRole("button", { name: "Send…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send now" }).click();

  const ravi = await eventually(async () => {
    await tick();
    return (await sent()).find((b) => b.includes("Did you miss it"));
  }, "the resend email");
  expect(ravi).toContain(mail("ravi"));
  await tick();
  expect((await sent()).filter((b) => b.includes("Did you miss it"))).toHaveLength(1);
});
