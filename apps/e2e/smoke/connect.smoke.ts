import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const EMAIL = process.env.SMOKE_EMAIL;
const PASSWORD = process.env.SMOKE_PASSWORD;
const SUB = process.env.SMOKE_SUB_ACCOUNT_ID;
const WEBINAR = process.env.SMOKE_WEBINAR_ID;

test.skip(!EMAIL || !PASSWORD, "SMOKE_EMAIL / SMOKE_PASSWORD not set");
test.describe.configure({ mode: "serial" });

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL!);
  await page.getByLabel("Password").fill(PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

/**
 * Follows the app's own redirects (never the provider's) and returns the first outside URL: the provider's approval
 * screen. Throws with the app's error redirect (e.g. ?zoom=setup) when it never leaves the app.
 */
async function providerUrl(request: APIRequestContext, path: string): Promise<URL> {
  let url = new URL(path, test.info().project.use.baseURL);
  const own = url.host;
  for (let i = 0; i < 5; i++) {
    const res = await request.get(url.toString(), { maxRedirects: 0 });
    const location = res.headers().location;
    if (!location) throw new Error(`${path}: stayed in the app (HTTP ${res.status()}) at ${url.pathname}${url.search}`);
    url = new URL(location, url);
    if (url.host !== own) return url;
  }
  throw new Error(`${path}: too many redirects inside the app, last ${url.pathname}${url.search}`);
}

/** Each Connect button: where it starts, and the provider hosts its approval screen may be on. */
const CONNECTS: { name: string; path: () => string | null; hosts: RegExp }[] = [
  { name: "Google Calendar (Your calendar)", path: () => "/api/calendar-oauth/google/start?for=me", hosts: /^accounts\.google\.com$/ },
  { name: "Zoom (Your calendar)", path: () => "/api/zoom/connect", hosts: /^(connect\.composio\.dev|backend\.composio\.dev|platform\.composio\.dev|zoom\.us)$/ },
  { name: "Facebook / Instagram (Social planner)", path: () => (SUB ? `/api/social/meta/start?sub=${SUB}` : null), hosts: /^www\.facebook\.com$/ },
  { name: "Facebook Login (Meta Ads)", path: () => (SUB ? `/api/meta-ads/start?sub=${SUB}` : null), hosts: /^www\.facebook\.com$/ },
  { name: "YouTube (webinars)", path: () => (SUB && WEBINAR ? `/api/youtube-oauth/start?sub=${SUB}&webinar=${WEBINAR}` : null), hosts: /^accounts\.google\.com$/ },
];

test("every Connect button reaches its provider's approval screen", async ({ page }) => {
  await signIn(page);
  const failures: string[] = [];
  for (const c of CONNECTS) {
    const path = c.path();
    if (!path) {
      test.info().annotations.push({ type: "skipped", description: `${c.name}: needs SMOKE_SUB_ACCOUNT_ID${c.name.startsWith("YouTube") ? " and SMOKE_WEBINAR_ID" : ""}` });
      continue;
    }
    try {
      const url = await providerUrl(page.request, path);
      if (!c.hosts.test(url.host)) throw new Error(`${c.name}: went to ${url.host}, expected ${c.hosts}`);
      // The approval page itself must load (an expired or wrong link would be an error page or a 4xx).
      const res = await page.request.get(url.toString(), { maxRedirects: 5 });
      if (res.status() >= 400) throw new Error(`${c.name}: ${url.host} answered HTTP ${res.status()}`);
      test.info().annotations.push({ type: "ok", description: `${c.name} → ${url.host}${url.pathname}` });
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  expect(failures, failures.join("\n")).toEqual([]);
});

test("main pages load without errors", async ({ page }) => {
  await signIn(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`));
  const pages = ["/", "/account/calendar", "/account/apps", "/account/security"];
  if (SUB) pages.push(`/s/${SUB}`, `/s/${SUB}/contacts`, `/s/${SUB}/conversations`, `/s/${SUB}/calendars`, `/s/${SUB}/funnels`, `/s/${SUB}/social/accounts`, `/s/${SUB}/meta-ads`, `/s/${SUB}/settings`);
  for (const p of pages) {
    const res = await page.goto(p);
    expect(res?.status() ?? 0, `${p} status`).toBeLessThan(400);
    await expect(page.getByText("Application error"), p).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
