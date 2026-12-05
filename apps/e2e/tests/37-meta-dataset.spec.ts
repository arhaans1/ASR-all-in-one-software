import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { db, eventually, newWorkspace, openBooking, sentTo, tick, unique } from "./helpers";

const PIXEL = "123456789012345";
/** Conversions API posts the mock received for the e2e dataset (JSON bodies). */
async function capiPosts() {
  return (await sentTo("graph")).filter((r) => r.method === "POST" && r.path.endsWith(`/${PIXEL}/events`));
}

test("Meta dataset: a test event, a refused token shown without the token, and an automatic Schedule event for a booking", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Pixel");
  await page.goto(`/s/${subAccountId}/pages/tracking`);
  await page.getByRole("button", { name: "Add dataset" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name").fill("Main pixel");
  await add.getByLabel("Dataset ID").fill(PIXEL);
  await add.getByLabel("Conversions API token").fill("e2e-capi-token-0123456789");
  await add.getByLabel("Test event code (optional)").fill("TEST123");
  await add.getByRole("button", { name: "Add dataset" }).click();
  await expect(add).toBeHidden();
  const [ds] = await db`select id, encrypted_token from meta_datasets where sub_account_id = ${subAccountId}`;
  expect(ds!.encrypted_token).not.toContain("e2e-capi-token-0123456789");

  // "Send test event": Meta's answer is shown; the token goes in the body, never the URL.
  await page.getByRole("button", { name: "Send test event" }).click();
  await expect(page.getByText(/Meta received 1 event \(fbtrace_id e2eTrace\)\. Look in Events Manager → Test events \(code TEST123\)/)).toBeVisible();
  const test1 = (await capiPosts()).at(-1)!;
  expect(test1.path).not.toContain("access_token");
  const body1 = test1.body as { access_token: string; test_event_code: string; partner_agent: string; data: { event_name: string; action_source: string }[] };
  expect(body1).toMatchObject({ access_token: "e2e-capi-token-0123456789", test_event_code: "TEST123", partner_agent: "asr-all-in-one" });
  expect(body1.data).toHaveLength(1);

  // A token Meta refuses: the error is shown, with the token masked.
  await page.getByRole("button", { name: "Edit Main pixel" }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Conversions API token").fill("e2e-bad-token-0123456789");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await page.getByRole("button", { name: "Send test event" }).click();
  const refused = page.getByText(/Meta didn't accept the test event: Error validating access token/);
  await expect(refused).toBeVisible();
  await expect(refused).not.toContainText("e2e-bad-token-0123456789");
  await expect(refused).toContainText("[token]");

  // Back to a good token, and the site's dataset with automatic events (Schedule on booking is on by default).
  await page.getByRole("button", { name: "Edit Main pixel" }).click();
  await page.getByRole("dialog").getByLabel("Conversions API token").fill("e2e-capi-token-0123456789");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByLabel("Meta dataset").selectOption({ label: `Main pixel (${PIXEL})` });
  await expect(page.getByLabel("Schedule on booking")).toBeChecked();
  await page.getByRole("button", { name: "Save tracking" }).click();
  await expect(page.getByText("Site tracking saved.")).toBeVisible();

  // A visitor books on the account's calendar.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  const email = `${unique("Booker")}@Gmail.com`;
  await visitor.getByLabel("Your name").fill("Divya Menon");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  const [appt] = await db`select id, tracking from appointments where calendar_id = ${calendarId}`;

  // The jobs tick sends it (after a short wait for the visitor's tracking), once.
  const before = (await capiPosts()).length;
  const sent = await eventually(
    async () => {
      await tick();
      return (await capiPosts()).slice(before).map((r) => r.body as { data: { event_name: string; event_id: string; action_source: string; user_data: Record<string, unknown> }[] }).find((b) => b.data[0]!.event_name === "Schedule");
    },
    "the Schedule event",
    45_000,
  );
  const event = sent.data[0]!;
  // The browser's Schedule event id when the page sent one (Meta counts the two once), else the booking's.
  expect(event.event_id).toBe(appt!.tracking?.event_id ?? `appt:${appt!.id}`);
  expect(event.action_source).toBe("website");
  const hash = (v: string) => createHash("sha256").update(v).digest("hex");
  expect(event.user_data.em).toEqual(expect.arrayContaining([hash(email.toLowerCase())]));
  expect(JSON.stringify(event.user_data)).not.toContain(email.toLowerCase());
  await tick();
  expect((await capiPosts()).slice(before).filter((r) => (r.body as { data: { event_name: string }[] }).data[0]!.event_name === "Schedule")).toHaveLength(1);
});
