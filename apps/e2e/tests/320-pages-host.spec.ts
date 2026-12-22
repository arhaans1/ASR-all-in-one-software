import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { APP_URL, PAGES_APP_URL, PAGES_ORIGIN } from "../servers/env";
import { db, newWorkspace, unique } from "./helpers";

// Custom HTML from the app's addresses on the isolated pages host (docs/FUNNELS.md "The pages host"), in a real browser:
// players get a real origin, the page never gets the app's, and forms, links and pop-ups work as before.

/** Vimeo and YouTube, as strict as the real ones: nothing shows without a real origin (storage throws in an opaque one). */
const PLAYER = `<!doctype html><body><script>
  try { localStorage.setItem('x', '1'); document.body.innerHTML = '<p id="playing">Playing</p>' } catch (e) { document.body.innerHTML = '<p id="blank">' + self.origin + '</p>' }
</script></body>`;
async function players(context: BrowserContext) {
  await context.route(/^https:\/\/(player\.vimeo\.com|www\.youtube-nocookie\.com|www\.youtube\.com)\//, (route) => route.fulfill({ contentType: "text/html", body: PLAYER }));
}

async function publishHtml(page: Page, subAccountId: string, title: string, slug: string, html: string) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New HTML page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Page name").fill(title);
  await dialog.getByLabel("Web address (optional)").fill(slug);
  await dialog.getByLabel("HTML").fill(html);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
}

const OFFER = `<!doctype html><html><head><title>Watch the video</title><meta property="og:title" content="Watch &amp; learn"></head><body>
<h1>Watch</h1>
<iframe id="vimeo" src="https://player.vimeo.com/video/76979871" width="320" height="180"></iframe>
<iframe id="youtube" src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" width="320" height="180"></iframe>
<p id="app"></p>
<a href="about">About us</a> <a href="#more">More</a>
<form method="post" action="{{form_action}}"><input name="name" aria-label="Name"><input name="email" aria-label="Email"><input type="hidden" name="_redirect" value="REDIRECT"><button>Send</button></form>
<div style="height:3000px"></div><h2 id="more">More here</h2>
<script>
  var seen = [self.origin, document.cookie];
  try { seen.push(String(parent.document.cookie)) } catch (e) { seen.push('blocked') }
  document.getElementById('app').textContent = seen.join('|');
</script></body></html>`;

test("custom pages: Vimeo and YouTube play from the pages host, which never sees the app; links and forms work as before", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PagesHost");
  const base = `${PAGES_APP_URL}/p/${subAccountId}`;
  await publishHtml(page, subAccountId, "Watch", "watch", OFFER.replace("REDIRECT", `/p/${subAccountId}/about`));
  await publishHtml(page, subAccountId, "About", "about", "<!doctype html><html><head><title>About us</title></head><body><h1>About page</h1></body></html>");

  for (const device of [{ viewport: { width: 1280, height: 800 } }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
    const context = await browser.newContext(device);
    await players(context);
    // Someone signed in to the CRM: the session's cookie is on the app's host.
    await context.addCookies([{ name: "sb-e2e-auth-token", value: "secret-session", url: PAGES_APP_URL }]);
    const visitor = await context.newPage();
    const sent: { url: string; cookie: string }[] = [];
    visitor.on("request", (r) => void r.allHeaders().then((h) => sent.push({ url: r.url(), cookie: h.cookie ?? "" }), () => {}));
    await visitor.goto(`${base}/watch?utm_source=fb`);

    await expect(visitor).toHaveTitle("Watch the video");
    expect(await visitor.locator('meta[property="og:title"]').getAttribute("content")).toBe("Watch & learn");
    const frame = visitor.frameLocator("#asr-page");
    await expect(frame.frameLocator("#vimeo").locator("#playing")).toBeVisible();
    await expect(frame.frameLocator("#youtube").locator("#playing")).toBeVisible();
    expect(await frame.locator("#youtube").getAttribute("src")).toContain("/embed/dQw4w9WgXcQ");
    // Its own origin, and no way to the app's cookies or window.
    const seen = (await frame.locator("#app").textContent())!;
    expect(seen.startsWith(`${PAGES_ORIGIN}|`)).toBe(true);
    expect(seen).toMatch(/\|blocked$/);
    expect(seen).not.toContain("secret-session");
    const toPages = sent.filter((r) => r.url.startsWith(PAGES_ORIGIN));
    expect(toPages.length).toBeGreaterThan(0);
    expect(toPages.filter((r) => r.cookie.includes("secret-session"))).toEqual([]);

    // The page sees its address without the frame's own parameter; the tracker sees the address visitors have.
    const inner = visitor.frames().find((f) => f.url().startsWith(`${PAGES_ORIGIN}/site/`))!;
    expect(await inner.evaluate(() => location.search)).toBe("?utm_source=fb");
    const tracked = await inner.evaluate(() => (window as unknown as { asrTracking: { get(): Record<string, string> } }).asrTracking.get());
    expect(tracked.event_source_url).toBe(`${base}/watch?utm_source=fb`);
    expect(tracked.utm_source).toBe("fb");

    // What the page stores stays in this page: every account's pages share the origin.
    await inner.evaluate(() => localStorage.setItem("mine", "1"));
    const other = await context.newPage();
    await other.goto(`${base}/about`);
    await expect(other.frameLocator("#asr-page").getByText("About page")).toBeVisible();
    expect(await other.frames().find((f) => f.url().startsWith(`${PAGES_ORIGIN}/site/`))!.evaluate(() => localStorage.getItem("mine"))).toBeNull();
    await other.close();

    // An anchor scrolls the page and stays; a link opens in the whole window, on the app's address.
    await frame.getByRole("link", { name: "More" }).click();
    await expect(frame.locator("#more")).toBeInViewport();
    expect(visitor.url()).toBe(`${base}/watch?utm_source=fb`);
    await frame.getByRole("link", { name: "About us" }).click();
    await visitor.waitForURL(`${base}/about`);
    await expect(visitor.frameLocator("#asr-page").getByText("About page")).toBeVisible();
    await visitor.goBack();

    // A plain form (no script): the lead is saved and its redirect takes the whole window.
    const email = `${unique("lead")}@gmail.com`;
    await frame.getByLabel("Name").fill("Asha");
    await frame.getByLabel("Email").fill(email);
    await frame.getByRole("button", { name: "Send" }).click();
    await visitor.waitForURL(`${base}/about`);
    await expect.poll(async () => (await db`select 1 from contacts where sub_account_id = ${subAccountId} and lower(email) = ${email}`).length).toBe(1);
    await context.close();
  }

  // Without the setting: the page as before, in the opaque sandbox.
  const plain = await page.request.get(`${APP_URL}/p/${subAccountId}/watch`);
  expect(plain.headers()["content-security-policy"]).not.toContain("allow-same-origin");
  expect(await plain.text()).toContain("<h1>Watch</h1>");
});

test("custom pages: a pop-up form opens and saves inside the frame", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PagesPopup");
  const field = (id: string, kind: string, label: string) => ({ id, kind, label, placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null });
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings) select agency_id, id, 'Opt-in', ${db.json([field("name", "first_name", "Your name"), field("email", "email", "Your email")])}, ${db.json({ validateLeads: false })} from sub_accounts where id = ${subAccountId} returning id`;
  await publishHtml(page, subAccountId, "Join", "join", `<!doctype html><html><head><title>Join</title></head><body><button data-asr-popup="${form!.id}">Join now</button></body></html>`);
  const visitor = await browser.newPage();
  await visitor.goto(`${PAGES_APP_URL}/p/${subAccountId}/join`);
  const frame = visitor.frameLocator("#asr-page");
  await frame.getByRole("button", { name: "Join now" }).click();
  const popup = frame.frameLocator('iframe[src*="/f/"]');
  const email = `${unique("popup")}@gmail.com`;
  await popup.getByLabel("Your name").fill("Asha Rao");
  await popup.getByLabel("Your email").fill(email);
  await popup.locator('button[type="submit"]').click();
  await expect.poll(async () => (await db`select 1 from contacts where sub_account_id = ${subAccountId} and lower(email) = ${email}`).length).toBe(1);
  await visitor.close();
});

test("the pages host serves public pages only: the app, its sign-in and its APIs are 404 there", async ({ request }) => {
  const id = "11111111-2222-4333-8444-555555555555";
  const get = (path: string) => request.get(`${PAGES_APP_URL}${path}`, { headers: { host: new URL(PAGES_ORIGIN).host, cookie: "sb-e2e-auth-token=x" }, maxRedirects: 0 });
  for (const path of ["/", "/login", "/signup", "/account", "/admin", "/invite/abc", `/s/${id}`, `/s/${id}/logo.png`, `/agency/${id}`, `/learn/${id}`, "/api/mcp", "/api/health", "/auth/callback", "/pricing"]) {
    const res = await get(path);
    expect(res.status(), path).toBe(404);
    expect(res.headers()["set-cookie"], path).toBeUndefined();
  }
  expect((await get("/forms.js")).status()).toBe(200);
  expect((await get("/api/page-frame")).headers()["content-security-policy"]).toContain("frame-ancestors");
});

test("a custom code section's video plays through the pages host", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PagesCode");
  const content = { sections: [{ type: "code", id: "c1", html: '<h2>See it</h2><iframe id="v" src="https://player.vimeo.com/video/76979871" width="320" height="180"></iframe>' }], theme: {} };
  await db`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at) select agency_id, id, 'Code', 'code', ${db.json(content)}, ${db.json(content)}, now() from sub_accounts where id = ${subAccountId}`;
  const context = await browser.newContext();
  await players(context);
  const visitor = await context.newPage();
  await visitor.goto(`${PAGES_APP_URL}/p/${subAccountId}/code`);
  await expect(visitor.frameLocator("iframe[data-asr-code]").frameLocator("#v").locator("#playing")).toBeVisible();
  // The section still fits its content, and its frame is the pages host's, never the app's.
  expect(await visitor.locator("iframe[data-asr-code]").getAttribute("src")).toBe(`${PAGES_ORIGIN}/api/page-frame`);
  await expect.poll(async () => (await visitor.locator("iframe[data-asr-code]").boundingBox())!.height).toBeGreaterThan(200);
  await context.close();
});
