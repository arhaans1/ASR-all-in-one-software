import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// Team Chat Webhooks (docs/COMM-HUB.md "Webhooks"): made in the app, a new message reaches the address at once (no tick
// runs in these tests), signed; a left-out client causes no request. The receiver is the mock server's /hooks/ address.

const say = async (page: Page, agencyId: string, subAccountId: string, text: string) => {
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  const box = page.getByRole("textbox", { name: "Message #General" });
  await box.fill(text);
  await box.press("Enter");
  await expect(page.getByTestId("comm-messages").getByText(text)).toBeVisible();
  await expect.poll(async () => (await db`select 1 from comm_messages where agency_id = ${agencyId} and body = ${text}`).length).toBe(1);
};

test("an owner makes webhooks, copies the secret once, and new messages arrive signed", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Hooks");
  const path = `/hooks/${unique("bot")}`;
  const got = async (at = path) => (await sentTo("hooks")).filter((r) => r.path === at);
  const [account] = await db<{ name: string }[]>`select name from sub_accounts where id = ${subAccountId}`;
  const client = account!.name;

  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("link", { name: "Webhooks" }).click();
  await expect(page.getByRole("heading", { name: "Team Chat Webhooks" })).toBeVisible();

  // Agency-wide (nobody's messages are skipped), and an address that isn't public is refused.
  const section = page.locator('[data-webhooks="agency"]');
  await section.getByRole("button", { name: "New webhook" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Grok Bot");
  await dialog.getByLabel("Address").fill("https://127.0.0.1/in");
  await expect(dialog.getByLabel("Direct messages")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Create webhook" }).click();
  await expect(dialog.getByRole("alert")).toContainText("isn't public");
  await dialog.getByLabel("Address").fill(`https://93.184.216.34${path}`);
  await dialog.getByRole("button", { name: "Create webhook" }).click();
  await expect(page.getByRole("dialog", { name: "Copy the signing secret" })).toBeVisible();
  const secret = await page.getByRole("dialog").locator("input[readonly]").inputValue();
  expect(secret).toMatch(/^[0-9a-f]{64}$/);
  await page.getByRole("button", { name: "Done" }).click();
  const row = page.locator('[data-webhook="Grok Bot"]');
  await expect(row).toContainText(`Secret ••••${secret.slice(-4)}`);
  await expect(row).toContainText("Nothing sent yet");

  await row.getByRole("button", { name: "Send test ping" }).click();
  await expect(row.getByRole("status")).toHaveText("Test ping delivered (HTTP 200).");
  await expect(row).toContainText("Working");
  expect((await got())[0]!.body).toMatchObject({ event: "team_chat.webhook.test" });

  await say(page, agencyId, subAccountId, "Is the page live?");
  await expect.poll(async () => (await got()).length, { timeout: 10_000 }).toBe(2);
  const [, sent] = await got();
  expect(sent!.body).toMatchObject({ event: "team_chat.message.created", agency_id: agencyId, conversation: { kind: "client", sub_account_id: subAccountId, sub_account_name: client }, message: { body: "Is the page live?", is_client_sender: false } });
  const [, ts, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sent!.headers!["x-asr-signature"]!)!;
  expect(mac).toBe(createHmac("sha256", secret).update(`${ts}.${sent!.raw}`).digest("hex"));

  // Leave this client out: its messages cause no request.
  await page.goto(`/agency/${agencyId}/chat/webhooks`);
  await row.getByRole("button", { name: "Edit" }).click();
  await dialog.getByLabel(client, { exact: true }).check();
  await expect(dialog).toContainText("1 left out");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(row).toContainText(`All clients except ${client}`);
  await say(page, agencyId, subAccountId, "Not for the bot");

  // Only this client, and an address that answers with an error.
  await page.goto(`/agency/${agencyId}/chat/webhooks`);
  await row.getByRole("button", { name: "Edit" }).click();
  await dialog.getByLabel("Address").fill(`https://93.184.216.34${path}/down`);
  await dialog.getByLabel("Which clients").selectOption("selected");
  await dialog.getByLabel(client, { exact: true }).check();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(row).toContainText(`Only ${client}`);
  await say(page, agencyId, subAccountId, "For the bot again");
  await expect.poll(async () => (await got(`${path}/down`)).length, { timeout: 10_000 }).toBe(1);
  expect((await got()).map((r) => (r.body as { message?: { body: string } }).message?.body)).not.toContain("Not for the bot");
  await page.goto(`/agency/${agencyId}/chat/webhooks`);
  await expect(row).toContainText("Last delivery failed");
  await expect(row).toContainText("HTTP 500");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/webhooks.png`, fullPage: true });

  // A new secret, off, and deleted.
  page.on("dialog", (d) => void d.accept());
  await row.getByRole("button", { name: "New secret" }).click();
  await expect(page.getByRole("dialog").locator("input[readonly]")).not.toHaveValue(secret);
  await page.getByRole("button", { name: "Done" }).click();
  await row.getByRole("checkbox").uncheck();
  await expect(row.getByText("Off", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Delete" }).click();
  await expect(row).toHaveCount(0);

  // Her own: personal, with direct messages to pick and her own messages skipped.
  await page.locator('[data-webhooks="personal"]').getByRole("button", { name: "New webhook" }).click();
  await dialog.getByLabel("Name").fill("Mine");
  await dialog.getByLabel("Address").fill(`https://93.184.216.34${path}/mine`);
  await dialog.getByLabel("Direct messages").check();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/form.png` });
  await dialog.getByRole("button", { name: "Create webhook" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator('[data-webhook="Mine"]')).toContainText("Skips your own messages");
  await say(page, agencyId, subAccountId, "My own words");
  await expect.poll(async () => (await db`select 1 from comm_webhook_queue`).length).toBe(0); // handled
  expect(await got(`${path}/mine`)).toEqual([]);
});
