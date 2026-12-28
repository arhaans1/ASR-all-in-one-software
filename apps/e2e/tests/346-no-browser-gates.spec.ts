import { devices, expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Nobody has to turn on notifications or add the app to the Home Screen to use the CRM (docs/PUSH.md): with
// notifications not asked about, or blocked, on a computer and in Safari on an iPhone, the pages just open.

async function works(page: Page, agencyId: string, subAccountId: string) {
  for (const [path, heading] of [[`/s/${subAccountId}/contacts`, "Contacts"], [`/agency/${agencyId}`, "Client accounts"]] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, exact: true }).first()).toBeVisible();
    await page.waitForLoadState("networkidle"); // the old screens came up once the page had loaded
    await expect(page.getByText(/Turn on notifications|Add to Home Screen|Notifications are blocked/)).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: /Add contact|New contact/ }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

for (const permission of ["default", "denied"] as const) {
  test(`computer, notifications ${permission}: the account and the agency open and work`, async ({ page }) => {
    await page.addInitScript((p) => Object.defineProperty(Notification, "permission", { get: () => p }), permission);
    const { agencyId, subAccountId } = await newWorkspace(page, "Nogate");
    await works(page, agencyId, subAccountId);
    // Still a choice, under My profile.
    await page.goto("/account/notifications");
    await expect(page.getByRole("heading", { name: /Notifications/ }).first()).toBeVisible();
  });
}

test("Safari on an iPhone, not on the Home Screen: the account and the agency open and work", async ({ browser }) => {
  const { defaultBrowserType: _ignored, ...iPhone } = devices["iPhone 13"];
  const ctx = await browser.newContext({ ...iPhone, baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  // Safari has no Notification or push outside the Home Screen app.
  await page.addInitScript(() => {
    for (const k of ["Notification", "PushManager"]) delete (window as unknown as Record<string, unknown>)[k];
    Object.defineProperty(navigator, "standalone", { value: false });
  });
  const { agencyId, subAccountId } = await newWorkspace(page, "Nogateios");
  await works(page, agencyId, subAccountId);
  await ctx.close();
});
