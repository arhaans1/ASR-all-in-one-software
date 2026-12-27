import { expect, test, type Page } from "@playwright/test";
import { createCipheriv, randomBytes } from "node:crypto";
import { chooseTrigger, db, inviteTeammate, newWorkspace, sentTo, tick } from "./helpers";

// docs/AUTOMATIONS.md "Notify team on WhatsApp": the QR worker and WhatsApp's Cloud API are servers/mocks.ts.

/** A channel's secret as the app seals it (packages/core/src/ai.ts), with the e2e key of servers/env.ts. */
function seal(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.alloc(32, 7), iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return ["v1", ...[iv, c.getAuthTag(), data].map((b) => b.toString("base64url"))].join(".");
}

async function newAutomation(page: Page, subAccountId: string, name: string, tag: string) {
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  await chooseTrigger(page, "Tag added");
  await page.locator("#trig-tag").fill(tag);
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Notify team", exact: true }).click();
  return page.url().split("/").pop()!;
}
async function saveAndTurnOn(page: Page) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Workflow is on. New events will enroll contacts.")).toBeVisible();
}
/** Someone who joined before invitations and signups asked for a phone: none on their profile. */
const clearPhone = (email: string) => db`update user_preferences set prefs = prefs - 'phone' where user_id = (select id from profiles where lower(email) = ${email})`;
const counts = async (sub: string) =>
  (await db<{ contacts: number; conversations: number; messages: number }[]>`select (select count(*)::int from contacts where sub_account_id = ${sub}) as contacts,
    (select count(*)::int from conversations where sub_account_id = ${sub}) as conversations, (select count(*)::int from messages where sub_account_id = ${sub}) as messages`)[0]!;

test("Notify team on WhatsApp: QR numbers, the official API with a template and a backup, phone numbers and warnings", async ({ page, browser }) => {
  test.slow();
  const { agencyId, subAccountId } = await newWorkspace(page, "NotifyWA");
  await clearPhone(await inviteTeammate(page, browser, subAccountId, "Punith Rao"));

  // The Team page shows who has no number, and an admin adds it.
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add Punith Rao's phone number" }).click();
  await page.getByRole("dialog").getByLabel("Phone number").fill("98111 12222");
  await page.getByRole("dialog").getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("+919811112222")).toBeVisible();
  await clearPhone(await inviteTeammate(page, browser, subAccountId, "Neha Iyer"));

  const channel = async (kind: string, address: string, settings: Record<string, string>, isDefault = false) =>
    (await db<{ id: string }[]>`insert into messaging_channels (agency_id, sub_account_id, kind, address, settings, encrypted_secret, is_default)
      values (${agencyId}, ${subAccountId}, ${kind}, ${address}, ${db.json(settings)}, ${seal(JSON.stringify({ accessToken: "e2e-wa-token" }))}, ${isDefault}) returning id`)[0]!.id;
  const main = `+9198${String(Date.now()).slice(-8)}`;
  const second = `+9197${String(Date.now()).slice(-8)}`;
  await channel("whatsapp_qr", main, { status: "connected", country: "IN" }, true);
  const secondId = await channel("whatsapp_qr", second, { status: "connected", country: "IN" });

  // ── WhatsApp linked by QR code ──
  const qrFlow = await newAutomation(page, subAccountId, "QR alert", "hot");
  await page.getByLabel("The account's admins").uncheck();
  await page.getByLabel("These team members").check();
  await page.getByLabel("Send by").selectOption("both");
  await page.getByLabel("Punith Rao", { exact: true }).check();
  await page.getByLabel("Neha Iyer", { exact: true }).check();
  await expect(page.getByText("Neha Iyer: no phone number saved, so no WhatsApp.")).toBeVisible();
  // The official API isn't connected here: choosing it says so, and nothing switches by itself.
  await page.getByLabel("Send through").selectOption("api");
  await expect(page.getByText("The official WhatsApp API isn't connected yet.")).toBeVisible();
  await expect(page.getByText("When is a template needed?")).toBeVisible();
  await page.getByLabel("Send through").selectOption("qr");
  await expect(page.getByText("When is a template needed?")).toBeHidden();
  // A typed number that is the sending number itself.
  await page.getByLabel("These WhatsApp numbers").check();
  await page.getByPlaceholder("+91 98765 43210, +91 98111 22333").fill(`${main}, +91 98111 12222`);
  await expect(page.getByText("A message from a number to itself may not ring")).toBeVisible();
  await page.getByLabel("Send from").selectOption(secondId);
  await expect(page.getByText("A message from a number to itself may not ring")).toBeHidden();
  await page.getByLabel("Subject").fill("Hot lead");
  await page.getByRole("textbox", { name: "Message" }).fill("Hi {{recipient.first_name | there}}, call {{contact.first_name}}.");
  await saveAndTurnOn(page);

  // ── The official API: template, variables and a backup ──
  await db`insert into whatsapp_templates (agency_id, sub_account_id, name, category, status, body, body_examples, meta_id)
    values (${agencyId}, ${subAccountId}, 'team_booking', 'UTILITY', 'approved', 'Hi {{1}}, new lead: {{2}}', ${db.json(["Punith", "Kiran"])}, 'm-team')`;
  const phoneNumberId = String(Date.now());
  const apiId = await channel("whatsapp", `+9196${String(Date.now()).slice(-8)}`, { phoneNumberId });
  const apiFlow = await newAutomation(page, subAccountId, "API alert", "vip");
  await page.getByLabel("The account's admins").uncheck();
  await page.getByLabel("These team members").check();
  await page.getByLabel("Send by").selectOption("whatsapp");
  await page.getByLabel("Punith Rao", { exact: true }).check();
  await page.getByLabel("Send through").selectOption("api");
  await expect(page.getByText("only delivers a message you write yourself within 24 hours")).toBeVisible();
  await expect(page.getByText("No template is picked yet")).toBeVisible();
  await page.getByLabel("Approved template", { exact: true }).selectOption({ label: await page.getByLabel("Approved template", { exact: true }).locator("option", { hasText: "team_booking" }).innerText() });
  await page.getByRole("textbox", { name: "{{1}}" }).fill("{{recipient.first_name}}");
  await page.getByRole("textbox", { name: "{{2}}" }).fill("{{contact.name}}");
  await page.getByLabel("If that can't send").selectOption("qr");
  await page.getByLabel("Subject").fill("VIP lead");
  await saveAndTurnOn(page);
  const [wf] = await db<{ steps: Record<string, unknown>[] }[]>`select steps from workflows where id = ${apiFlow}`;
  expect(wf!.steps[0]).toMatchObject({ channel: "whatsapp", whatsappVia: "api", whatsappBackup: "qr", template: "team_booking", params: ["{{recipient.first_name}}", "{{contact.name}}"] });

  // After a reload the step reads back as saved.
  await page.reload();
  await page.getByRole("button", { name: /Step 1 · Notify team/ }).click();
  await expect(page.getByLabel("Send through")).toHaveValue("api");
  await expect(page.getByLabel("If that can't send")).toHaveValue("qr");
  await expect(page.getByRole("textbox", { name: "{{1}}" })).toHaveValue("{{recipient.first_name}}");

  const lead = async (first: string, tag: string) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name) values (${agencyId}, ${subAccountId}, ${first}, 'Shah') returning id`;
    await db`update contacts set tags = array[${tag}] where id = ${c!.id}`;
  };
  await lead("Kiran", "hot");
  await lead("Meera", "vip");
  await tick();
  await tick();

  const qrSent = (await sentTo("wa-worker")).filter((r) => r.path.includes(secondId));
  // Punith's typed number is the same phone as their own: one message. The main number gets its own.
  expect(qrSent.map((r) => r.body.to).sort()).toEqual([main, "+919811112222"].sort());
  expect(String(qrSent.find((r) => r.body.to === "+919811112222")!.body.text)).toMatch(/^Hi Punith, call Kiran\./);
  expect(String(qrSent.find((r) => r.body.to === main)!.body.text)).toMatch(/^Hi there, call Kiran\./);
  const apiSent = (await sentTo("graph")).filter((r) => r.path.includes(`/${phoneNumberId}/messages`));
  expect(apiSent).toHaveLength(1);
  expect(apiSent[0]!.body).toMatchObject({ to: "919811112222", type: "template", template: { name: "team_booking", components: [{ type: "body", parameters: [{ text: "Punith" }, { text: "Meera Shah" }] }] } });

  const log = async (id: string) => (await db<{ detail: string }[]>`select detail from workflow_events where workflow_id = ${id} and detail like 'Notify team%' order by created_at`).map((e) => e.detail);
  expect((await log(qrFlow))[0]).toContain("WhatsApp sent to 2; no WhatsApp to Neha Iyer: no phone number saved");
  expect((await log(apiFlow))[0]).toBe("Notify team: VIP lead: WhatsApp sent to 1");

  // The API number goes down: the backup picked in the step sends instead, and the log says so.
  await db`update messaging_channels set settings = ${db.json({ phoneNumberId, registration: "pending" })} where id = ${apiId}`;
  await lead("Dev", "vip");
  await tick();
  await tick();
  expect((await log(apiFlow)).at(-1)).toContain("through the backup (WhatsApp (QR)) to Punith Rao");

  // Nothing of it is in Conversations; the only contacts are the three leads.
  expect(await counts(subAccountId)).toEqual({ contacts: 3, conversations: 0, messages: 0 });
});
