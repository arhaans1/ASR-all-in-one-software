import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Visited a page": a contact we know (they opted in from this browser) opens a page, and the
// automation with the "Visited a page" trigger for that page starts for them.
test("visited a page: a known contact opening the chosen page starts the automation", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Visits");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href");

  // The automation: "Visited a page" on the delivery (thank-you) page.
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Read the guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  await page.getByLabel("Trigger").selectOption({ label: "Visited a page" });
  const pagePick = page.getByLabel("Page", { exact: true });
  await expect(pagePick.locator("option", { hasText: "Any published page" })).toHaveCount(1);
  const thanksId = await pagePick.locator("option", { hasText: "/free-guide-thank-you" }).getAttribute("value");
  await pagePick.selectOption(thanksId!);
  await expect(page.getByText(/at most once a day per page/)).toBeVisible();
  await page.getByRole("button", { name: "Add step" }).first().click();
  await page.getByRole("menuitem", { name: "Add tag" }).click();
  await page.getByLabel("Tag", { exact: true }).fill("read the guide");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  const [wf] = await db<{ trigger: { type: string; pageId: string } }[]>`select trigger from workflows where sub_account_id = ${subAccountId} and name = 'Read the guide'`;
  expect(wf!.trigger).toEqual({ type: "page_visited", pageId: thanksId });

  // A stranger opens the opt-in page: nobody is known yet, nothing starts. She opts in (now known) and lands on the
  // thank-you page, which starts the automation for her.
  const visitor = await browser.newPage();
  await visitor.goto(optinUrl!);
  const email = `${unique("visit")}@gmail.com`;
  await visitor.getByRole("button", { name: "Get it free" }).click();
  const form = visitor.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name*" }).fill("Priya Sharma");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 12346");
  await form.getByRole("textbox", { name: "Email*" }).fill(email);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  await visitor.waitForURL(/free-guide-thank-you/);
  const enrolled = await eventually(async () => {
    const rows = await db<{ email: string }[]>`select c.email from workflow_enrollments e join workflows w on w.id = e.workflow_id
      join contacts c on c.id = e.contact_id where w.sub_account_id = ${subAccountId} and w.name = 'Read the guide'`;
    return rows.length ? rows : undefined;
  }, "the automation started");
  expect(enrolled).toEqual([{ email }]);

  // Opening it again the same day doesn't start it again.
  await visitor.reload();
  await eventually(async () => {
    const [r] = await db<{ views: number }[]>`select views from page_visits where page_id = ${thanksId} order by first_at desc limit 1`;
    return r && r.views >= 2 ? r : undefined;
  }, "second view counted");
  const [n] = await db<{ n: number }[]>`select count(*)::int as n from workflow_enrollments e join workflows w on w.id = e.workflow_id
    where w.sub_account_id = ${subAccountId} and w.name = 'Read the guide'`;
  expect(n!.n).toBe(1);
});
