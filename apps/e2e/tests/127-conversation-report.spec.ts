import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Conversations".
test("reporting: conversation report by channel and sender, with CSV", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Inbox");
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, 'Asha') returning id`;
  const [c] = await db`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${contact!.id}) returning id`;
  await db`insert into messages (agency_id, sub_account_id, conversation_id, channel, direction, body, origin, created_at) values
    (${agencyId}, ${subAccountId}, ${c!.id}, 'whatsapp', 'inbound', 'Hi', null, now() - interval '30 minutes'),
    (${agencyId}, ${subAccountId}, ${c!.id}, 'whatsapp', 'outbound', 'Hello!', 'ai', now() - interval '25 minutes'),
    (${agencyId}, ${subAccountId}, ${c!.id}, 'whatsapp', 'inbound', 'Price?', null, now() - interval '10 minutes')`;

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.locator("[data-conversation-report-link]").click();
  await page.waitForURL(/reporting\/conversations/);
  const totals = page.locator("[data-conversation-totals]");
  await expect(totals).toContainText("Messages received2");
  await expect(totals).toContainText("Median first reply5 min");
  await expect(totals).toContainText("Reply rate50.0%");
  await expect(page.locator('[data-row="WhatsApp (API)"]')).toContainText("50.0%");

  await page.getByRole("link", { name: "Sent by" }).click();
  await expect(page.locator('[data-row="AI replies"]')).toContainText("5 min");

  const res = await page.request.get(`/s/${subAccountId}/reporting/conversations/export?days=30&by=sender`);
  expect(res.headers()["content-type"]).toContain("text/csv");
  expect(await res.text()).toContain('"AI replies","0","1"');
});
