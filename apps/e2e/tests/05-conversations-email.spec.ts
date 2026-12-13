import { expect, test } from "@playwright/test";
import { APP_URL, INBOUND_TOPIC } from "../servers/env";
import { db, eventually, mock, newWorkspace, sentTo, unique } from "./helpers";

test("Conversations: send an email to a contact, and their reply (through Amazon SES) lands in the same thread", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Inbox");
  const email = `${unique("rohan")}@gmail.com`;

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Rohan");
  await dialog.getByLabel("Last name").fill("Mehta");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // Message from the contact page opens their conversation.
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);
  await page.getByLabel("Send as").selectOption("email");
  await page.getByLabel("Subject").fill("Your appointment");
  await page.getByLabel("Message").fill("Hi Rohan, can you come in on Tuesday?");
  await expect(page.getByText("No messages yet. Say hello below.")).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // The sent email shows in the thread straight away, without a reload.
  await expect(page.getByText("Hi Rohan, can you come in on Tuesday?")).toBeVisible();
  await expect(page.getByText("No messages yet. Say hello below.")).toBeHidden();

  // Sent with Amazon SES (the mock), from the account's built-in address, with a signed Reply-To.
  const sent = await eventually(async () => (await sentTo("ses")).find((r) => r.path === "/v2/email/outbound-emails" && JSON.stringify(r.body).includes(email)), "the SES send");
  const body = sent.body as { ReplyToAddresses: string[]; Content: { Simple: { Subject: { Data: string } } } };
  expect(body.Content.Simple.Subject.Data).toBe("Your appointment");
  const replyTo = /<([^>]+)>/.exec(body.ReplyToAddresses[0]!)![1]!;
  expect(replyTo).toMatch(/@reply\.e2e\.test$/);
  const [out] = await db`select m.status, m.provider_message_id from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${contact.id} and m.direction = 'outbound'`;
  expect(out).toMatchObject({ status: "sent" });

  // Rohan replies: SES receives it and posts it through SNS (signed) to the app.
  const mime = [
    `From: Rohan Mehta <${email}>`,
    `To: ${replyTo}`,
    "Subject: Re: Your appointment",
    `Message-ID: <${unique("reply")}@mail.gmail.com>`,
    `In-Reply-To: <${out!.provider_message_id}@ap-south-1.amazonses.com>`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    "Tuesday at 11 works for me. Thanks!",
    "",
    "On Mon, Inbox Clinic wrote:",
    "> Hi Rohan, can you come in on Tuesday?",
    "",
  ].join("\r\n");
  const receipt = {
    notificationType: "Received",
    mail: { source: email, destination: [replyTo], commonHeaders: { subject: "Re: Your appointment" } },
    receipt: { recipients: [replyTo], spamVerdict: { status: "PASS" }, virusVerdict: { status: "PASS" }, dmarcVerdict: { status: "PASS" }, action: { type: "SNS", topicArn: INBOUND_TOPIC, encoding: "UTF8" } },
    content: mime,
  };
  const signed = await mock<Record<string, string>>("/__mock/sns-sign", { topicArn: INBOUND_TOPIC, message: JSON.stringify(receipt) });
  const res = await fetch(`${APP_URL}/api/email/inbound`, { method: "POST", headers: { "content-type": "text/plain; charset=UTF-8", "x-amz-sns-message-type": "Notification" }, body: JSON.stringify(signed) });
  expect(res.status).toBe(204);

  // A forged notification (not signed by SNS) is refused.
  const forged = await fetch(`${APP_URL}/api/email/inbound`, { method: "POST", body: JSON.stringify({ ...signed, Message: signed.Message!.replace("Tuesday", "Never") }) });
  expect(forged.status).toBe(403);

  const [inbound] = await db`select m.body, m.channel, m.subject from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${contact.id} and m.direction = 'inbound'`;
  expect(inbound).toMatchObject({ channel: "email" });
  expect(inbound!.body).toContain("Tuesday at 11 works for me.");
  // The quoted original is left out, and the reply joins the same conversation.
  expect(inbound!.body).not.toContain("> Hi Rohan");
  const conversations = await db`select id from conversations where contact_id = ${contact.id}`;
  expect(conversations).toHaveLength(1);
  await page.reload();
  await expect(page.getByText("Tuesday at 11 works for me. Thanks!", { exact: true })).toBeVisible();
  await expect(page.getByText("Hi Rohan, can you come in on Tuesday?", { exact: true })).toBeVisible();
});
