import { expect, test } from "@playwright/test";
import { mock, newWorkspace } from "./helpers";

/**
 * My profile → Calendar: Connected calendar and Zoom stacked on the left, "What it does" on the right (no gap under
 * the row), official Google Calendar / Zoom logos on the buttons, and "Connect Zoom" reaching Zoom's approval screen
 * (Composio's link page, stood in for here). A rejected Composio API key says it's a setup problem, not "try again".
 */
test("Your calendar: two-column layout with brand logos; Connect Zoom reaches the approval screen; a bad Composio key is a setup problem", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await newWorkspace(page, "YourCal");
  await page.goto("/account/calendar");

  const calendar = page.getByTestId("calendar-card");
  const zoom = page.getByTestId("zoom-card");
  const what = page.getByRole("heading", { name: "What it does" }).locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(calendar.getByText("Not connected")).toBeVisible();
  await expect(zoom.getByText("Not connected")).toBeVisible();

  // Layout: Zoom sits right under the calendar card in the left column; "What it does" is the right column at the top.
  const [c, z, w] = await Promise.all([calendar.boundingBox(), zoom.boundingBox(), what.boundingBox()]);
  expect(Math.abs(z!.x - c!.x)).toBeLessThan(2);
  expect(z!.y - (c!.y + c!.height)).toBeLessThanOrEqual(32);
  expect(w!.x).toBeGreaterThan(c!.x + c!.width);
  expect(Math.abs(w!.y - c!.y)).toBeLessThan(2);

  // Official logos on the Connect buttons.
  const google = page.getByRole("link", { name: "Connect Google Calendar" });
  await expect(google.locator('svg[data-logo="google-calendar"]')).toBeVisible();
  // New connections go through ASR's own Google app, also from the older Composio address.
  await expect(google).toHaveAttribute("href", "/api/calendar-oauth/google/start?for=me");
  const old = await page.request.get("/api/google-calendar/connect", { maxRedirects: 0 });
  expect(old.status()).toBe(307);
  expect(new URL(old.headers().location!).pathname + new URL(old.headers().location!).search).toBe("/api/calendar-oauth/google/start?for=me");
  const connectZoom = page.getByRole("link", { name: "Connect Zoom" });
  await expect(connectZoom.locator('svg[data-logo="zoom"]')).toBeVisible();
  await expect(zoom.locator('svg[data-logo="zoom"]').first()).toBeVisible();

  // Connect Zoom → Zoom's approval screen through Composio (the enabled managed config, the person's own Composio user).
  const res = await page.request.get("/api/zoom/connect", { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers().location).toMatch(/^https:\/\/connect\.composio\.dev\/link\/ca_e2e_\d+$/);
  const linkCalls = (await mock<{ path: string; body: { auth_config_id: string; user_id: string; callback_url: string } }[]>("/__mock/requests?service=backend")).filter((r) => r.path === "/api/v3.1/connected_accounts/link");
  expect(linkCalls.at(-1)!.body).toMatchObject({ auth_config_id: "ac_zoom_e2e", user_id: expect.stringMatching(/^asr-/), callback_url: expect.stringMatching(/\/api\/zoom\/callback$/) });

  // In the browser: the click shows "Opening Zoom…" at once and the app sends it on to the approval screen. Composio's
  // own pages are never loaded (they redirect between their hosts), so the navigation is stopped there. Playwright doesn't
  // route a request the server redirected, so the stand-in for the app's answer sends the browser on itself.
  await page.route(/^https:\/\/([a-z0-9-]+\.)?composio\.dev\//, (r) => r.fulfill({ contentType: "text/html", body: "<title>Zoom approval (stand-in)</title><h1>Allow ASR to use Zoom?</h1>" }));
  let hop: { status: number; to: string } | null = null;
  await page.route("**/api/zoom/connect", async (r) => {
    const res = await r.fetch({ maxRedirects: 0 });
    hop = { status: res.status(), to: res.headers().location ?? "" };
    await r.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(hop.to)})</script>` });
  });
  await connectZoom.click();
  await page.waitForURL(/composio\.dev\//);
  await expect(page.getByRole("heading", { name: "Allow ASR to use Zoom?" })).toBeVisible();
  expect(hop).toEqual({ status: 307, to: expect.stringMatching(/^https:\/\/connect\.composio\.dev\/link\/ca_e2e_\d+$/) });
  await page.unroute("**/api/zoom/connect");

  // Composio rejects the key: the page says it's on our side (and nothing else breaks).
  await mock("/__mock/composio", { badKey: true });
  try {
    await page.goto("/api/zoom/connect");
    await page.waitForURL(/\/account\/calendar\?zoom=setup/);
    await expect(page.getByTestId("zoom-card").getByRole("alert")).toContainText("isn't set up correctly on our side");
  } finally {
    await mock("/__mock/composio", { badKey: false });
  }

  // Phone width: one column (calendar, Zoom, What it does), no sideways scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/account/calendar");
  // Measure only once all three are on screen (boundingBox is null for a card that hasn't rendered yet).
  for (const card of [page.getByTestId("calendar-card"), page.getByTestId("zoom-card"), what]) await expect(card).toBeVisible();
  const [c2, z2, w2] = await Promise.all([page.getByTestId("calendar-card").boundingBox(), page.getByTestId("zoom-card").boundingBox(), what.boundingBox()]);
  expect(z2!.y).toBeGreaterThan(c2!.y + c2!.height - 1);
  expect(w2!.y).toBeGreaterThan(z2!.y + z2!.height - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
