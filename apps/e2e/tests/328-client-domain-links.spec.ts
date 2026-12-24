import { expect, test, type Browser, type Page } from "@playwright/test";
import { APP_URL } from "../servers/env";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

// Links in messages on the client's own domain (docs/FUNNELS.md): a broadcast's unsubscribe links, a booking's manage link
// and a contract's link open on the account's working domain, and the ones sent earlier on the app's address keep working.

/**
 * A visitor's browser where https://<host> is the client's domain: what it asks that address for goes to the app with the
 * domain's own Host and Origin, as the platform passes them on. `seen` lists every other web address the browser asked for.
 */
async function visitorOn(browser: Browser, host: string) {
  const context = await browser.newContext();
  const seen: string[] = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== host) {
      if (/^https?:$/.test(url.protocol)) seen.push(url.href);
      return route.abort();
    }
    const response = await route.fetch({
      url: `${APP_URL}${url.pathname}${url.search}`,
      headers: { ...route.request().headers(), "x-forwarded-host": host, "x-forwarded-proto": "https" },
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  return { page: await context.newPage(), seen, close: () => context.close() };
}

const mailsTo = async (email: string) => (await sentTo("ses")).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/")).filter((b) => b.includes(email));
const linksIn = (mail: string) => [...mail.matchAll(/https?:\/\/[^"\s\\<>]+/g)].map((m) => m[0]);

async function broadcast(page: Page, subAccountId: string, name: string, email: string) {
  const before = (await mailsTo(email)).length;
  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  await page.getByLabel("Subject").fill(name);
  await page.getByLabel("Message").fill(`Hi, this is ${name}.`);
  await page.getByRole("button", { name: /^Save( draft)?$/ }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Send…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send now" }).click();
  return eventually(async () => {
    await tick();
    return (await mailsTo(email))[before];
  }, `the email of ${name}`);
}

test("links in messages open on the client's own domain once it works, on the app's address until then, and old ones keep working", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "OwnLinks");
  const host = `${unique("www")}.e2e-coach.test`;
  const email = `${unique("asha")}@gmail.com`;
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Asha', ${email}) returning id`;
  const unsubscribed = async () => Boolean((await db`select unsubscribed_at from contacts where id = ${contact!.id}`)[0]!.unsubscribed_at);

  // The domain is added, but its DNS isn't in place yet: links stay on the app's address.
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  await page.getByRole("dialog").getByLabel("Domain").fill(host);
  await page.getByRole("dialog").getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  const early = await broadcast(page, subAccountId, "Before the domain", email);
  const oldLink = linksIn(early).find((l) => l.includes("/u/"))!;
  const oldHeader = linksIn(early).find((l) => l.includes("/api/unsubscribe/"))!;
  expect([new URL(oldLink).origin, new URL(oldHeader).origin]).toEqual([APP_URL, APP_URL]);
  expect(early).not.toContain(host);

  // It works (marked by hand: DNS can't be checked here): the next email's links are all on it.
  await db`update domains set status = 'active' where hostname = ${host}`;
  const mail = await broadcast(page, subAccountId, "On the domain", email);
  const link = linksIn(mail).find((l) => l.includes("/u/"))!;
  const header = linksIn(mail).find((l) => l.includes("/api/unsubscribe/"))!;
  expect([new URL(link).origin, new URL(header).origin]).toEqual([`https://${host}`, `https://${host}`]);
  expect(mail).not.toContain(APP_URL);

  // Asha opens it: the page and its button work there, and nothing is asked of the app's own address.
  const asha = await visitorOn(browser, host);
  await asha.page.goto(link);
  await expect(asha.page.getByRole("heading", { name: "Unsubscribe from emails?" })).toBeVisible();
  await expect(asha.page).not.toHaveTitle(/ASR/);
  expect(await unsubscribed()).toBe(false);
  await asha.page.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(asha.page.getByRole("heading", { name: "You're unsubscribed" })).toBeVisible();
  expect(new URL(asha.page.url()).host).toBe(host);
  expect(await unsubscribed()).toBe(true);
  // The header's address opened in a browser goes to the same page, still on the domain.
  // (A relative redirect; a routed browser can't follow one, so it's read here.)
  const hop = await page.request.get(`${APP_URL}${new URL(header).pathname}`, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
  expect([hop.status(), hop.headers().location]).toEqual([303, new URL(link).pathname]);
  expect(asha.seen.filter((u) => u.startsWith(APP_URL) || /asrmediapro/.test(u))).toEqual([]);
  await asha.close();

  // Mail apps' one-click unsubscribe (a POST), on the domain and with the earlier email's address.
  const post = (url: string, headers: Record<string, string> = {}) =>
    page.request.post(`${APP_URL}${new URL(url).pathname}`, { headers, form: { "List-Unsubscribe": "One-Click" }, maxRedirects: 0 });
  for (const go of [() => post(header, { "x-forwarded-host": host }), () => post(oldHeader)]) {
    await db`update contacts set unsubscribed_at = null where id = ${contact!.id}`;
    expect((await go()).status()).toBe(200);
    expect(await unsubscribed()).toBe(true);
  }
  // The page linked in the earlier email.
  await db`update contacts set unsubscribed_at = null where id = ${contact!.id}`;
  const old = await browser.newPage();
  await old.goto(oldLink);
  await old.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(old.getByRole("heading", { name: "You're unsubscribed" })).toBeVisible();
  expect(new URL(old.url()).origin).toBe(APP_URL);
  await old.close();
  expect(await unsubscribed()).toBe(true);

  // A contract: the link the team copies is on the domain, opens there, and on the app's address too.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("contract");
  await nd.getByLabel("Client").selectOption(contact!.id);
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  await page.getByLabel("Agreement text").fill("We agree to the terms.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const field = page.locator(`input[value*="/doc/"]`).first();
  await expect(field).toBeVisible();
  const docLink = await field.inputValue();
  expect(new URL(docLink).origin).toBe(`https://${host}`);
  const client = await visitorOn(browser, host);
  await client.page.goto(docLink);
  await expect(client.page.getByText("We agree to the terms.")).toBeVisible();
  expect(client.seen.filter((u) => u.startsWith(APP_URL))).toEqual([]);
  await client.close();
  expect((await page.request.get(`${APP_URL}${new URL(docLink).pathname}`)).status()).toBe(200);

  // Every other kind of shared link is answered on the domain: never sent to the app's address or its sign-in page.
  for (const path of ["/book/manage/x.y", "/pay/retry/x.y", "/invoice/x.y", "/credit-note/x.y", "/rate/x", "/billing-details/x.y", "/w/room/x.y", "/l/x.y.z"]) {
    const res = await page.request.get(`${APP_URL}${path}`, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
    const location = res.headers().location ?? "";
    expect(location, path).not.toMatch(/localhost|login/);
  }

  // The domain stops working: new links are on the app's address again.
  await db`update domains set status = 'error' where hostname = ${host}`;
  await db`update contacts set unsubscribed_at = null where id = ${contact!.id}`;
  const late = await broadcast(page, subAccountId, "Domain has a problem", email);
  expect(late).not.toContain(host);
  expect(linksIn(late).some((l) => l.startsWith(`${APP_URL}/u/`))).toBe(true);
});
