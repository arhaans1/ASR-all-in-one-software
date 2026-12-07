import { expect, test, type Page } from "@playwright/test";
import { newWorkspace, studentSignIn, unique } from "./helpers";

async function newGroup(page: Page, subAccountId: string, name: string) {
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const url = page.url().split("?")[0]!;
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  return url;
}

test("joining groups: members ask to join with answers and the team approves; an open group is one click", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Join");
  // A first group the members are added to, so they can use the portal.
  const cohort = await newGroup(page, subAccountId, "Cohort 1");
  const emails = [`${unique("join-a")}@gmail.com`, `${unique("join-b")}@gmail.com`];
  await page.goto(`${cohort}?tab=members`);
  for (const [email, name] of [[emails[0]!, "Neha Kapoor"], [emails[1]!, "Ravi Sharma"]] as const) {
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByText(email)).toBeVisible();
  }

  // The circle: members can ask, with one question.
  const circle = await newGroup(page, subAccountId, "Accountability circle");
  const circleId = circle.split("/").pop()!;
  await page.getByLabel("Who can join").selectOption("request");
  await page.getByLabel(/Questions when they ask/).fill("What's your goal for this month?");
  await page.locator("form").filter({ has: page.getByLabel("Who can join") }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members can ask to join; you approve them on Members.")).toBeVisible();

  // Neha asks; she can take it back and ask again.
  const a = await browser.newPage();
  await studentSignIn(a, subAccountId, emails[0]!);
  await a.goto(`/learn/${subAccountId}/groups/${circleId}`);
  const panel = a.locator("[data-join-group]");
  await expect(panel.getByText("Ask to join. The team looks at each request.")).toBeVisible();
  await panel.getByLabel("What's your goal for this month?").fill("Walk 10k steps a day");
  await panel.getByRole("button", { name: "Ask to join" }).click();
  await expect(panel.getByText("Request sent")).toBeVisible();
  await panel.getByRole("button", { name: "Cancel my request" }).click();
  await expect(panel.getByRole("button", { name: "Ask to join" })).toBeVisible();
  await panel.getByLabel("What's your goal for this month?").fill("Walk 10k steps a day");
  await panel.getByRole("button", { name: "Ask to join" }).click();
  await expect(panel.getByText("Request sent")).toBeVisible();

  // The team sees the answer on Members and approves.
  await page.goto(`${circle}?tab=members`);
  const req = page.locator("[data-join-request]");
  await expect(page.getByText("Asking to join (1)")).toBeVisible();
  await expect(req.getByText("Walk 10k steps a day")).toBeVisible();
  await req.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved. They're a member now.")).toBeVisible();
  await expect(req).toHaveCount(0);
  await expect(page.getByRole("table").getByText(emails[0]!)).toBeVisible();
  await a.reload();
  await expect(a.getByRole("textbox", { name: "Write a post" })).toBeVisible();

  // Open: Ravi joins with one click.
  await page.goto(`${circle}?tab=settings`);
  await page.getByLabel("Who can join").selectOption("open");
  await page.locator("form").filter({ has: page.getByLabel("Who can join") }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members can join this group themselves.")).toBeVisible();
  const b = await browser.newPage();
  await studentSignIn(b, subAccountId, emails[1]!);
  await b.goto(`/learn/${subAccountId}/groups/${circleId}`);
  await b.locator("[data-join-group]").getByRole("button", { name: "Join group" }).click();
  await expect(b.getByText("You're in! Welcome to the group.")).toBeVisible();
  await expect(b.getByRole("textbox", { name: "Write a post" })).toBeVisible();
});
