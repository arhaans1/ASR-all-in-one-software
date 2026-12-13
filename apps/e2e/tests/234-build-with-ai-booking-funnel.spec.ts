import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/AI-BUILDER.md, docs/CUSTOM-PAGES.md: a call funnel built from the chat (servers/mocks.ts `callFunnelScript`)
// whose booking step is a custom HTML page with its own booking form (booking.js). Live, booking a time sends the
// visitor on to the funnel's next step: the published page carries it in <meta name="asr-next-step">.
test("Build with AI: booking on a custom funnel step goes on to the next step", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { subAccountId } = await newWorkspace(page, "BuildCallFunnel");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"c".repeat(24)}CAL1`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill(`Build a strategy call funnel for calendar ${calendarId}: a booking page, then a booked page.`);
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 120_000 });

  const [funnel] = await db<{ id: string }[]>`select id from funnels where sub_account_id = ${subAccountId} and name = 'Strategy call'`;
  expect(funnel, "the build made the funnel").toBeTruthy();
  const steps = await db<{ slug: string }[]>`select p.slug from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${funnel!.id} order by s.position`;
  expect(steps.map((s) => s.slug)).toEqual(["strategy-call", "strategy-call-booked"]);

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(chat.getByText("Shall I publish it?")).toBeVisible({ timeout: 60_000 });
  await chat.getByLabel("Message").fill("Yes, publish.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("It's live.")).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await db<{ status: string }[]>`select status from funnels where id = ${funnel!.id}`)[0]!.status).toBe("published");

  // Live: the booking page knows its next step, and booking a time goes there.
  const visitor = await browser.newPage();
  const email = `${unique("meera")}@gmail.com`;
  await visitor.goto(`/p/${subAccountId}/strategy-call`);
  await expect(visitor.locator('meta[name="asr-next-step"]')).toHaveAttribute("content", new RegExp(`/p/${subAccountId}/strategy-call-booked$`));
  await visitor.locator(".asr-time").first().click();
  await visitor.getByLabel("Your name").fill("Meera Iyer");
  await visitor.getByLabel("Your email").fill(email);
  await visitor.getByRole("button", { name: "Book my call" }).click();
  await visitor.waitForURL(new RegExp(`/p/${subAccountId}/strategy-call-booked`));
  await expect(visitor.getByRole("heading", { name: /Your call is booked/ })).toBeVisible();
  const appts = await db<{ status: string }[]>`
    select a.status from appointments a join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  expect(appts).toEqual([{ status: "booked" }]);
  await visitor.close();
});
