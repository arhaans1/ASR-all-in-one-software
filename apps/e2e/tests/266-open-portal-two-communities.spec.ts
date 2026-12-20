import { expect, test } from "@playwright/test";
import { newWorkspace, unique } from "./helpers";

// "Open member portal" in an account with two communities (docs/MULTI-PORTAL.md, docs/COURSES.md "Team in the portal"):
// each has its own address name (a portal_settings row each), and /s/<account>/open-portal still signs the team member
// in to the first one, its address straight from the account's page, the button and /learn/<account>; with ?portal= the
// other one. The About card is headed "About this community".
test("Open member portal with two communities: open-portal, the button and /learn/<account> all open", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "OpenTwoPortals");
  const area = `/s/${subAccountId}/learning`;
  const slugOf = (s: string) => unique(s).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 32).replace(/-+$/, "");
  const mainSlug = slugOf("main");
  const vipSlug = slugOf("vip");

  // The first community: its main community (made when an admin opens the Community tab) and an address name.
  await page.goto(`${area}/community`);
  await page.goto(`${area}/domain`);
  await page.getByLabel(/Address name/).fill(mainSlug);
  await page.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${mainSlug}$`));

  // A second community with its own address name: the account now has two portal settings rows.
  await page.goto(`${area}/communities`);
  await page.getByRole("button", { name: "New community" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("VIP");
  await page.getByRole("dialog").getByRole("button", { name: "Create community" }).click();
  await expect(page.getByText("VIP added. You're working on it now")).toBeVisible();
  await page.goto(`${area}/domain`);
  await page.getByLabel(/Address name/).fill(vipSlug);
  await page.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${vipSlug}$`));

  // /learn/<account> while signed in to the app: through open-portal to the first community's address, signed in.
  const direct = await page.context().newPage();
  const hop = direct.waitForResponse((r) => r.url().endsWith(`/s/${subAccountId}/open-portal`));
  await direct.goto(`/learn/${subAccountId}`);
  expect((await hop).status()).toBe(307);
  await direct.waitForURL(new RegExp(`/learn/${mainSlug}/?$`));
  await expect(direct.getByRole("button", { name: "Account menu" })).toBeVisible();
  // The About card is headed "About this community", with the business name under it.
  const about = direct.getByRole("region", { name: "About this community" }).first();
  await expect(about.getByRole("heading", { name: "About this community" })).toBeVisible();
  await expect(about.getByTestId("about-title")).not.toHaveText("About this community");
  await direct.close();

  // The route itself, both ways: a redirect to the right community, never an error.
  const first = await page.request.get(`/s/${subAccountId}/open-portal`, { maxRedirects: 0 });
  expect(first.status()).toBe(307);
  expect(new URL(first.headers().location!, page.url()).pathname).toBe(`/learn/${mainSlug}`);
  const vip = await page.request.get(`/s/${subAccountId}/open-portal?portal=${await vipId(page, area)}`, { maxRedirects: 0 });
  expect(vip.status()).toBe(307);
  expect(new URL(vip.headers().location!, page.url()).pathname).toBe(`/learn/${vipSlug}`);

  // The button, on the community being worked on (VIP) and then on the first one.
  await page.goto(`${area}/courses`);
  const vipTab = await page.context().newPage();
  await vipTab.goto(page.url());
  await vipTab.getByTestId("open-member-portal").click();
  await vipTab.waitForURL(new RegExp(`/learn/${vipSlug}/?$`));
  await expect(vipTab.getByRole("button", { name: "Account menu" })).toBeVisible();
  await vipTab.close();
  // The pick is saved by a server action: wait for it to answer before a new tab reads the remembered community.
  const picked = page.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"]);
  await page.getByLabel("Community you're working on").selectOption(subAccountId);
  await picked;
  await expect(page.getByLabel("Community you're working on")).toHaveValue(subAccountId);
  const mainTab = await page.context().newPage();
  await mainTab.goto(page.url());
  await mainTab.getByTestId("open-member-portal").click();
  await mainTab.waitForURL(new RegExp(`/learn/${mainSlug}/?$`));
  await expect(mainTab.getByRole("button", { name: "Account menu" })).toBeVisible();
  await mainTab.close();
});

/** The VIP community's id, from its row on the Communities tab (the row's test id is community-<id>). */
async function vipId(page: import("@playwright/test").Page, area: string): Promise<string> {
  await page.goto(`${area}/communities`);
  const testId = await page.locator("[data-testid^='community-']").filter({ hasText: "VIP" }).first().getAttribute("data-testid");
  return testId!.replace("community-", "");
}
