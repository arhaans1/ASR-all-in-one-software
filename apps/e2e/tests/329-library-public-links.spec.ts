import { createHash, randomBytes } from "node:crypto";
import { devices, expect, test, type APIRequestContext, type Browser, type Locator, type Page } from "@playwright/test";
import { APP_URL, R2_APP_URL } from "../servers/env";
import { db, newWorkspace, unique } from "./helpers";

// Public links to private Library documents (docs/ONBOARDING-REVAMP.md §4 "Public links"), on the app server with
// Cloudflare R2 on, as in production: the link opens without signing in on a computer and a phone, only while it's on,
// on the client's own domain once it has one, and shows the new version after the file is replaced.

const pdf = (text: string) => ({ mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7\n% ${text}\n${"x".repeat(2000)}\n%%EOF`) });
const PHONE = { viewport: { width: 390, height: 844 }, userAgent: devices["iPhone 13"].userAgent, isMobile: true, hasTouch: true };

async function upload(page: Page, subAccountId: string, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  await page.getByLabel("Files to upload").setInputFiles(files);
  for (const f of files) await expect(page.getByRole("button", { name: `Preview ${f.name}`, exact: true })).toBeVisible();
}

async function openLinkDialog(page: Page, name: string) {
  await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Public link" }).click();
  const dialog = page.getByRole("dialog", { name: "Public link" });
  await expect(dialog.getByRole("switch", { name: "Public link" })).toBeEnabled();
  return dialog;
}

/** Flips the switch, which moves once the server has saved it. */
async function turn(dialog: Locator, on: boolean) {
  await dialog.getByRole("switch").click();
  await expect(dialog.getByRole("switch")).toBeChecked({ checked: on });
}

/** Someone signed out opens the link: what the browser got, read in the page itself. */
async function visit(browser: Browser, link: string, options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext(options);
  try {
    expect(await context.cookies()).toEqual([]);
    const page = await context.newPage();
    // Headless Chromium has no PDF viewer in every build, so the file is read from a page on the same address.
    await page.goto(new URL("/robots.txt", link).href);
    const got = await page.evaluate(async (url) => {
      const res = await fetch(url);
      return { status: res.status, redirected: res.redirected, headers: Object.fromEntries(res.headers), text: await res.text() };
    }, link);
    return got;
  } finally {
    await context.close();
  }
}

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
async function connect(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post(`${R2_APP_URL}/api/oauth/register`, { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  const ask = { response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" };
  await page.goto(`${R2_APP_URL}/oauth/authorize?${new URLSearchParams(ask)}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const { access_token } = await (await request.post(`${R2_APP_URL}/api/oauth/token`, { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } })).json();
  let id = 0;
  return async (name: string, args: Record<string, unknown>) => {
    const r = await request.post(`${R2_APP_URL}/api/mcp`, {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as { result: { content: { text: string }[]; isError?: boolean } };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as Record<string, any>;
  };
}

test("a PDF's public link: opens signed out on a computer and a phone, stops when it's off, and shows the new version", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PublicLinks");
  await upload(page, subAccountId, [{ name: "offer.pdf", ...pdf("first version") }, { name: "private.pdf", ...pdf("secret") }, { name: "notes.html", mimeType: "text/html", buffer: Buffer.from("<script>document.title='ran'</script>") }]);

  // Private by default: no link yet, and the app sends a signed-out visitor to sign in.
  let dialog = await openLinkDialog(page, "offer.pdf");
  await expect(dialog.getByRole("switch")).not.toBeChecked();
  await expect(dialog.getByLabel("Link to the file")).toHaveCount(0);
  expect((await db`select count(*)::int as n from media_short_links where sub_account_id = ${subAccountId}`)[0]!.n).toBe(0);

  await turn(dialog, true);
  const link = await dialog.getByLabel("Link to the file").inputValue();
  expect(link).toMatch(new RegExp(`^${R2_APP_URL}/files/[0-9a-f]{32}$`));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: R2_APP_URL });
  await dialog.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await page.keyboard.press("Escape");
  const card = page.getByRole("region", { name: "Files" }).getByRole("listitem");
  await expect(card.filter({ hasText: "offer.pdf" }).getByText("Public", { exact: true })).toBeVisible();
  await expect(card.filter({ hasText: "private.pdf" }).getByText("Public", { exact: true })).toHaveCount(0);

  for (const [device, options] of [["computer", {}], ["phone", PHONE]] as const) {
    const got = await visit(browser, link, options);
    expect([got.status, got.redirected], device).toEqual([200, false]);
    expect(got.text, device).toContain("first version");
    expect(got.headers).toMatchObject({ "content-type": "application/pdf", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow, noarchive", "x-content-type-options": "nosniff", "accept-ranges": "bytes" });
    expect(got.headers["content-disposition"]).toMatch(/^inline; filename="offer\.pdf"/);
  }
  // Viewers read a part at a time.
  const part = await fetch(link, { headers: { range: "bytes=0-7" } });
  expect([part.status, part.headers.get("content-range")?.split("/")[0], await part.text()]).toEqual([206, "bytes 0-7", "%PDF-1.7"]);
  expect((await fetch(link, { method: "HEAD" })).headers.get("content-type")).toBe("application/pdf");

  // The other file has no link: nothing guessed opens anything, and its id isn't one.
  const [other] = await db`select id from media_assets where sub_account_id = ${subAccountId} and name = 'private.pdf'`;
  for (const path of [`/files/${"0".repeat(32)}`, `/files/${String(other!.id).replaceAll("-", "")}`]) {
    const res = await fetch(`${R2_APP_URL}${path}`, { redirect: "manual" });
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("This file is no longer available");
  }

  // Off: the link stops at once. On again: the same link.
  dialog = await openLinkDialog(page, "offer.pdf");
  await turn(dialog, false);
  await expect(page.getByText("Public link off. The link no longer opens the file.")).toBeVisible();
  const off = await visit(browser, link);
  expect([off.status, off.headers["cache-control"], off.headers["x-robots-tag"]]).toEqual([404, "private, no-store", "noindex, nofollow, noarchive"]);
  expect(off.text).toContain("This file is no longer available");
  await turn(dialog, true);
  await expect(dialog.getByLabel("Link to the file")).toHaveValue(link);
  await page.keyboard.press("Escape");
  expect((await visit(browser, link)).status).toBe(200);

  // A new version: the same link opens it, the older one is under Archived.
  await page.getByLabel("New version of offer.pdf").setInputFiles({ name: "offer-2027.pdf", ...pdf("second version") });
  await expect(page.getByText("New version of offer.pdf is in. The older one is under Archived.")).toBeVisible();
  const next = await visit(browser, link);
  expect(next.text).toContain("second version");
  expect(next.text).not.toContain("first version");
  const rows = await db`select name, deleted_at is not null as archived from media_assets where sub_account_id = ${subAccountId} and name like 'offer%' order by archived`;
  expect(rows.map((r) => ({ ...r }))).toEqual([{ name: "offer.pdf", archived: false }, { name: "offer.pdf", archived: true }]);

  // A web page is only ever downloaded, from storage and not from the app's address.
  dialog = await openLinkDialog(page, "notes.html");
  await turn(dialog, true);
  const html = await fetch(await dialog.getByLabel("Link to the file").inputValue(), { redirect: "manual" });
  expect(html.status).toBe(302);
  expect(new URL(html.headers.get("location")!).origin).not.toBe(R2_APP_URL);
  expect((await fetch(html.headers.get("location")!)).headers.get("content-disposition")).toMatch(/^attachment/);
  await page.keyboard.press("Escape");

  // The dialog on a phone: everything fits.
  await page.setViewportSize({ width: 390, height: 844 });
  dialog = await openLinkDialog(page, "offer.pdf");
  await expect(dialog.getByRole("button", { name: "Copy link" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Search engines: the app's robots.txt keeps them out.
  expect(await (await fetch(`${R2_APP_URL}/robots.txt`)).text()).toBe("User-agent: *\nDisallow: /files/\n");
});

test("links are on the client's own domain once it works, and AI tools turn them on, off and replace the file", async ({ page, request }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "LinkDomain");
  await upload(page, subAccountId, [{ name: "guide.pdf", ...pdf("guide one") }]);
  const [file] = await db`select id from media_assets where sub_account_id = ${subAccountId} and name = 'guide.pdf'`;
  const at = { sub_account_id: subAccountId, file_id: file!.id };
  const mcp = await connect(page, request);

  expect(await mcp("get_library_file_public_link", at)).toMatchObject({ publicLink: false, url: null });
  const first = await mcp("set_library_file_public_link", { ...at, enabled: true });
  expect(first.url).toMatch(/^http:\/\/[^/]+\/files\/[0-9a-f]{32}$/);
  const path = new URL(first.url).pathname;

  // A domain that isn't working yet changes nothing; once it is, the link is on it (and the old address still works).
  const host = `${unique("www")}.e2e-coach.test`;
  await db`insert into domains (agency_id, sub_account_id, hostname, status) values (${agencyId}, ${subAccountId}, ${host}, 'pending')`;
  expect((await mcp("get_library_file_public_link", at)).url).toBe(first.url);
  await db`update domains set status = 'active' where hostname = ${host}`;
  expect((await mcp("get_library_file_public_link", at)).url).toBe(`https://${host}${path}`);
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  const dialog = await openLinkDialog(page, "guide.pdf");
  await expect(dialog.getByLabel("Link to the file")).toHaveValue(`https://${host}${path}`);

  const on = (h: string | null) => request.get(`${R2_APP_URL}${path}`, { headers: h ? { "x-forwarded-host": h, "x-forwarded-proto": "https" } : {}, maxRedirects: 0 });
  for (const h of [host, null]) {
    const res = await on(h);
    expect([res.status(), res.headers()["content-type"], res.headers()["x-robots-tag"]]).toEqual([200, "application/pdf", "noindex, nofollow, noarchive"]);
    expect(await res.text()).toContain("guide one");
  }
  const robots = await request.get(`${R2_APP_URL}/robots.txt`, { headers: { "x-forwarded-host": host } });
  expect(await robots.text()).toContain("User-agent: *\nAllow: /\nDisallow: /files/");

  const replaced = await mcp("replace_library_file", { ...at, base64: pdf("guide two").buffer.toString("base64"), name: "guide-v2.pdf" });
  expect(replaced).toMatchObject({ id: file!.id, name: "guide.pdf", publicLink: true, url: `https://${host}${path}` });
  expect(await (await on(host)).text()).toContain("guide two");
  expect(await mcp("set_library_file_public_link", { ...at, enabled: false })).toMatchObject({ publicLink: false, url: null });
  for (const h of [host, null]) expect((await on(h)).status()).toBe(404);
});

test("Library file: picking a private PDF for an email or a reply puts its public link in and turns it on", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "LinkPicker");
  await upload(page, subAccountId, [{ name: "prices.pdf", ...pdf("prices") }]);
  const link = async () => {
    const [row] = await db`select l.token, l.enabled from media_short_links l join media_assets m on m.id = l.media_asset_id where m.sub_account_id = ${subAccountId} and m.name = 'prices.pdf'`;
    return row?.enabled ? `${R2_APP_URL}/files/${row.token}` : null;
  };
  expect(await link()).toBeNull();

  // A broadcast's text, at the cursor.
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Prices");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const message = page.getByLabel("Message", { exact: true });
  await message.fill("Our prices:");
  await page.getByRole("button", { name: "Insert a link to a Library file" }).click();
  const picker = page.getByRole("dialog", { name: "Add from Library" });
  await expect(picker.getByText(/Anyone with the link can open the file/)).toBeVisible();
  await expect(picker.getByText("Private: turns its link on")).toBeVisible();
  await picker.getByRole("button", { name: "Pick prices.pdf" }).click();
  await expect(page.getByText(/Public link turned on for prices\.pdf/)).toBeVisible();
  await expect(message).toHaveValue(`Our prices: ${await link()}`);
  expect(await link()).not.toBeNull();

  // A designed email's button: the link field, with the file's link on already.
  await page.getByRole("button", { name: "Designed" }).click();
  await page.getByRole("button", { name: "Button", exact: true }).first().click();
  await page.getByRole("button", { name: "Link to a Library file", exact: true }).click();
  await expect(picker.getByText("Public link on")).toBeVisible();
  await picker.getByRole("button", { name: "Pick prices.pdf" }).click();
  await expect(page.getByLabel("Button link", { exact: true })).toHaveValue((await link())!);
  expect(APP_URL).not.toBe(R2_APP_URL);
});
