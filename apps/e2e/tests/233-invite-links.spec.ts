import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// Invite links (docs/COURSES.md "Invite links"): the team makes a link to a group whose joining is closed; a signed-out
// visitor opens it, joins with name and email, and the sign-in link they get by email opens the group. The link counts
// the join and shows who joined by it (so does the Members tab); once turned off it says it no longer works.
test("invite links: a signed-out visitor joins a closed group by link", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "InviteLinks");

  await page.goto(`/s/${subAccountId}/learning/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Inner Circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const groupId = /community\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();

  // The team makes a link with a name and a limit.
  const card = page.getByTestId("invite-links");
  await expect(card).toContainText("No invite links yet.");
  await card.getByLabel("Name (only you see it)").fill("Launch webinar");
  await card.getByLabel("Most joins (optional)").fill("10");
  await card.getByRole("button", { name: "Make invite link" }).click();
  await expect(page.getByText("Invite link made.")).toBeVisible();
  const field = card.getByLabel("Invite link: Launch webinar");
  await expect(field).toHaveValue(new RegExp(`/learn/${subAccountId}/invite/[0-9a-f]{32}$`));
  const url = await field.inputValue();
  await expect(card).toContainText("0 of 10 used");

  // A signed-out visitor opens it and joins.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(new URL(url).pathname);
  await expect(visitor.getByRole("heading", { name: "Join Inner Circle" })).toBeVisible();
  const email = `${unique("ravi")}@gmail.com`;
  const before = (await sentTo("ses")).length;
  await visitor.getByLabel("First name").fill("Ravi");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Join", exact: true }).click();
  await expect(visitor.getByText(/You're in\. We've emailed you a sign-in link/)).toBeVisible();

  const link = await eventually(async () => {
    for (const m of (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/").replace(/\\u0026|&amp;/g, "&"))) {
      const found = new RegExp(`https?:[^"\\s]*?/learn/${subAccountId}/access/[A-Za-z0-9._~-]+(\\?next=[^"\\s]+)?`).exec(m);
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email");
  expect(decodeURIComponent(link)).toContain(`next=/groups/${groupId}`);

  const [member] = await db<{ source: string; status: string }[]>`
    select m.source, m.status from community_members m join contacts c on c.id = m.contact_id
    where m.community_id = ${groupId} and c.email = ${email}`;
  expect(member).toEqual({ source: "invite", status: "active" });

  // The team sees the join, and turning the link off stops it.
  await page.reload();
  await expect(card).toContainText("1 of 10 used");
  await expect(card).toContainText("Latest: Ravi");
  await page.goto(`/s/${subAccountId}/learning/community/${groupId}?tab=members`);
  await expect(page.getByText(`${email} · invite: Launch webinar`)).toBeVisible();
  await page.goto(`/s/${subAccountId}/learning/community/${groupId}?tab=settings`);
  await card.getByRole("button", { name: "Turn off" }).click();
  await expect(card.getByRole("button", { name: "Turn on" })).toBeVisible();
  const other = await (await browser.newContext()).newPage();
  await other.goto(new URL(url).pathname);
  await expect(other.getByTestId("invite-off")).toBeVisible();
});
