import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("webinar room: a Watch now viewer asks a question; the team answers it from the webinar page and the answer reaches the room", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "WebQa");
  await page.goto(`/s/${subAccountId}/webinars`);
  await page.getByRole("button", { name: "New webinar" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Smile Masterclass");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/webinars\/[0-9a-f-]{36}/);
  const webinarId = /webinars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Registration", { exact: true }).selectOption("published");
  await page.getByLabel(/^Video link/).fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("checkbox", { name: /^Watch now/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(async () => (await db`select status, schedule->>'instantWatch' iw from webinars where id = ${webinarId}`)[0]).toMatchObject({ status: "published", iw: "true" });

  // A viewer picks Watch now and lands in the room.
  const email = `${unique("viewer")}@gmail.com`;
  const v = await browser.newPage();
  await v.goto(`/w/${webinarId}`);
  await v.getByRole("radio", { name: /Watch now/ }).check();
  await v.getByLabel("Your name").fill("Deepa Menon");
  await v.getByLabel("Email").fill(email);
  await v.getByLabel("WhatsApp number").fill("98450 88888");
  await v.getByRole("button", { name: "Watch now" }).click();
  await v.waitForURL(/\/w\/room\//);

  // She asks a question from the Q&A panel.
  await v.getByRole("button", { name: "Q&A" }).click();
  await v.getByLabel("Question").fill("Is whitening safe for sensitive teeth?");
  await v.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(v.getByText("Is whitening safe for sensitive teeth?")).toBeVisible();
  await expect.poll(async () => (await db`select count(*)::int n from webinar_questions where webinar_id = ${webinarId}`)[0]!.n).toBe(1);

  // The team sees it waiting, with its count on the tab, and answers.
  await page.goto(`/s/${subAccountId}/webinars/${webinarId}?tab=questions`);
  const q = page.locator("div.rounded-xl").filter({ hasText: "Is whitening safe for sensitive teeth?" }).last();
  await expect(q).toContainText("Deepa Menon");
  await expect(q).toContainText("Waiting");
  await q.getByLabel("Answer").fill("Yes. We use a gentle gel and check your teeth first.");
  await q.getByRole("button", { name: "Answer", exact: true }).click();
  await expect(q).toContainText("Answered");

  // The answer shows in her room (it checks every 20 seconds; a reload shows it straight away).
  await v.reload();
  await v.getByRole("button", { name: /^Q&A/ }).click();
  await expect(v.getByText("Yes. We use a gentle gel and check your teeth first.")).toBeVisible();
});
