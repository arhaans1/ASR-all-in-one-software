import { expect, test } from "@playwright/test";
import { GRAPH_PAGE_ID } from "../servers/env";
import { db, newWorkspace, sentTo } from "./helpers";

/** Facebook posts the mock received for the e2e Page (form bodies, as Graph gets them). */
async function graphPosts(edge: "feed" | "comments" | "subscribed_apps") {
  return (await sentTo("graph")).filter((r) => r.method === "POST" && new RegExp(`/${edge}$`).test(r.path)).map((r) => new URLSearchParams(String(r.body)));
}

test("social planner: connect a Facebook Page, post now with a first comment, schedule one, and approve one", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Social");

  // Facebook Login: the app's start route sends the person to Facebook's dialog (checked here); the dialog itself is
  // stubbed and sends them straight back with a code and the same state. (A redirect hop can't be routed, so the
  // start route's answer is taken in hand.)
  await page.route(/\/api\/social\/meta\/start\?sub=/, async (route) => {
    const start = await route.fetch({ maxRedirects: 0 });
    const dialog = new URL(start.headers()["location"]!);
    expect(dialog.origin + dialog.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
    expect(dialog.searchParams.get("client_id")).toBe("e2e-social-app");
    const back = new URL(dialog.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", "e2e-code");
    back.searchParams.set("state", dialog.searchParams.get("state")!);
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await page.goto(`/s/${subAccountId}/social/accounts`);
  await page.getByRole("link", { name: "Connect with Facebook" }).click();
  await expect(page.getByText("Connected 1 Facebook Page and 0 Instagram accounts.")).toBeVisible();
  await expect(page.getByText("E2E Clinic").first()).toBeVisible();
  await expect(page.getByText("Comments and messages: on")).toBeVisible();
  const [account] = await db`select platform, page_id, status, encrypted_token from social_accounts where sub_account_id = ${subAccountId}`;
  expect(account).toMatchObject({ platform: "facebook", page_id: GRAPH_PAGE_ID, status: "connected" });
  expect(account!.encrypted_token).not.toContain("e2e-page-token");

  // 1. Post now, with a first comment.
  const before = (await graphPosts("feed")).length;
  await page.goto(`/s/${subAccountId}/social/new`);
  await page.getByRole("checkbox", { name: /E2E Clinic/ }).check();
  await page.getByLabel("Text", { exact: true }).fill("Open on Sunday this week, 10 am to 2 pm.");
  await page.getByLabel("First comment (optional)").fill("#clinic #sunday");
  await page.getByRole("button", { name: "Post now" }).click();
  await page.waitForURL(/social\/[0-9a-f-]{36}$/);
  const nowId = /social\/([0-9a-f-]{36})$/.exec(page.url())![1]!;
  await expect.poll(async () => (await db`select status from social_posts where id = ${nowId}`)[0]!.status, { timeout: 15_000 }).toBe("posted");
  await page.reload();
  await expect(page.getByText("Posted", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "View" })).toHaveAttribute("href", new RegExp(`^https://www\\.facebook\\.com/${GRAPH_PAGE_ID}_`));
  const feed = (await graphPosts("feed")).slice(before);
  expect(feed.map((b) => b.get("message"))).toEqual(["Open on Sunday this week, 10 am to 2 pm."]);
  expect(feed[0]!.get("access_token")).toBe("e2e-page-token");
  expect(feed[0]!.get("appsecret_proof")).toMatch(/^[0-9a-f]{64}$/);
  expect((await graphPosts("comments")).at(-1)!.get("message")).toBe("#clinic #sunday");
  const [target] = await db`select t.status, t.comment_status from social_post_targets t where t.post_id = ${nowId}`;
  expect(target).toMatchObject({ status: "posted", comment_status: "posted" });

  // 2. Scheduled for tomorrow: nothing goes to Facebook yet.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await page.goto(`/s/${subAccountId}/social/new`);
  await page.getByRole("checkbox", { name: /E2E Clinic/ }).check();
  await page.getByLabel("Text", { exact: true }).fill("New physiotherapy slots next week.");
  await page.getByLabel("Date and time").fill(`${tomorrow}T10:30`);
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await page.waitForURL((u) => /social\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(nowId));
  const laterId = /social\/([0-9a-f-]{36})$/.exec(page.url())![1]!;
  await expect(page.getByText("Scheduled", { exact: true }).first()).toBeVisible();
  const [later] = await db`select status, scheduled_at from social_posts where id = ${laterId}`;
  expect(later!.status).toBe("scheduled");
  expect(later!.scheduled_at.toISOString().slice(0, 16)).toBe(new Date(`${tomorrow}T10:30`).toISOString().slice(0, 16));
  expect((await graphPosts("feed")).length).toBe(before + 1);

  // The planner's calendar shows both.
  await page.goto(`/s/${subAccountId}/social`);
  await expect(page.getByText(/Open on Sunday this week/).first()).toBeVisible();

  // 3. With client approval on, a post waits; the agency approving it is recorded as an override, and it's scheduled.
  await page.goto(`/s/${subAccountId}/social/accounts`);
  await page.getByLabel("Posts need approval before they go out").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  await page.goto(`/s/${subAccountId}/social/new`);
  await page.getByRole("checkbox", { name: /E2E Clinic/ }).check();
  await page.getByLabel("Text", { exact: true }).fill("Our new clinic timings from January.");
  await page.getByLabel("Date and time").fill(`${tomorrow}T12:00`);
  await page.getByRole("button", { name: "Send for approval" }).click();
  await page.waitForURL((u) => /social\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(nowId) && !u.pathname.endsWith(laterId));
  const approvalId = /social\/([0-9a-f-]{36})$/.exec(page.url())![1]!;
  await expect(page.getByText("Waiting for approval").first()).toBeVisible();
  await page.getByRole("button", { name: /^Approve/ }).click();
  await expect.poll(async () => (await db`select status, approval_status from social_posts where id = ${approvalId}`)[0]).toMatchObject({ status: "scheduled", approval_status: "overridden" });
  await page.reload();
  await expect(page.getByText("Approved by the agency (override)")).toBeVisible();

  // On a phone, the composer (new and existing posts) fits the screen: the format picker and media button wrap.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of [`/s/${subAccountId}/social/new`, `/s/${subAccountId}/social/${laterId}`]) {
    await page.goto(url);
    await expect(page.getByLabel("Format")).toBeVisible();
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
    expect(scroll, `${url} is ${scroll}px wide on a ${width}px screen`).toBeLessThanOrEqual(width);
  }
});
