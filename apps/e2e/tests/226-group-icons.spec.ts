import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Group icons and channel emoji (docs/COMMUNITY.md "Group icon" and "Channels"): the team sets them under Settings;
// members see the icon beside the group's name and the emoji before the channel's name.

test("a group's icon and a channel's emoji show in the member portal", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "GroupIcons");
  const email = `${unique("meera")}@gmail.com`;

  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Sunrise club");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const groupId = page.url().split("?")[0]!.split("/").pop()!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();

  await page.getByLabel(/^Icon/).fill("https://cdn.example.com/sun-icon.png");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("img", { name: "Current icon" })).toBeVisible();
  await expect.poll(async () => (await db`select icon_url from communities where id = ${groupId}`)[0]?.icon_url).toBe("https://cdn.example.com/sun-icon.png");

  // A channel's emoji: one emoji only.
  const wins = page.getByLabel("Emoji for Wins");
  await wins.fill("ab");
  await wins.locator("xpath=ancestor::form").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Pick one emoji")).toBeVisible();
  await wins.fill("🏆");
  await wins.locator("xpath=ancestor::form").getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select emoji from community_channels where community_id = ${groupId} and name = 'Wins'`)[0]!.emoji).toBe("🏆");

  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/groups/${groupId}`);
  const icon = student.getByTestId("group-icon");
  await expect(icon).toBeVisible();
  expect(await icon.getAttribute("style")).toContain("https://cdn.example.com/sun-icon.png");
  // On desktop the group's channels are in the sidebar (docs/COMMUNITY.md "Portal shell"): the emoji, or a # without one.
  const ids = Object.fromEntries((await db<{ id: string; name: string }[]>`select id, name from community_channels where community_id = ${groupId}`).map((c) => [c.name, c.id]));
  const side = (name: string) => student.locator(`[data-portal-sidebar] [data-sidebar-channel="${ids[name]}"]`);
  await expect(side("Wins")).toBeVisible();
  await expect(side("Wins")).toContainText("🏆");
  await expect(side("General")).toBeVisible();
  await expect(side("General").locator("svg")).toHaveCount(1);
});
