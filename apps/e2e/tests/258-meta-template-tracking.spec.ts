import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

const PIXEL = "234567890123456";
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

// Tracking audit P2-14: a visitor from a Meta ad with the full URL template (docs/META_ADS.md "URL parameters") opts in.
// Every key lands on the contact; the form's reply gives the page the person's hashes for the Pixel (advanced matching,
// with the same external_id as the server); and the Conversions API Lead carries fbc, fbp, email, phone, name, country
// and the contact id, with the browser's event id.
test("a lead from a Meta ad with the full URL template: contact, Pixel matching and Conversions API", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { subAccountId: sub } = await newWorkspace(page, "MetaTpl");

  // The site's Meta dataset (automatic Lead on form submit is on by default).
  await page.goto(`/s/${sub}/pages/tracking`);
  await page.getByRole("button", { name: "Add dataset" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name").fill("Ads pixel");
  await add.getByLabel("Dataset ID").fill(PIXEL);
  await add.getByLabel("Conversions API token").fill("e2e-capi-token-0123456789");
  await add.getByRole("button", { name: "Add dataset" }).click();
  await expect(add).toBeHidden();
  await page.getByLabel("Meta dataset").selectOption({ label: `Ads pixel (${PIXEL})` });
  await page.getByRole("button", { name: "Save tracking" }).click();
  await expect(page.getByText("Site tracking saved.")).toBeVisible();

  // A lead magnet funnel, published.
  await page.goto(`/s/${sub}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Ad guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = (await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href"))!;

  // The ad's link as Meta fills the template (spaces and all), plus the click id Meta adds.
  const ad = {
    utm_source: "facebook",
    utm_medium: "paid_social",
    utm_campaign: "Diwali Sale 2026",
    utm_content: "Video 1 - Hook A",
    utm_term: "Chennai 25-45",
    utm_id: "120210000000000001",
    utm_campaign_id: "120210000000000001",
    utm_adset: "Chennai 25-45",
    utm_adset_id: "120210000000000002",
    utm_ad: "Video 1 - Hook A",
    utm_ad_id: "120210000000000003",
    placement: "Facebook_Mobile_Feed",
    site_source_name: "fb",
  };
  const url = new URL(optinUrl, page.url());
  for (const [k, v] of Object.entries(ad)) url.searchParams.set(k, v);
  url.searchParams.set("fbclid", "TESTCLICK");

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const visitor = await ctx.newPage();
  const replies: Record<string, unknown>[] = [];
  // Read on its way to the page: the thank-you page opens right after, and the browser drops the last page's answers.
  await visitor.route(/\/api\/forms\/[0-9a-f-]{36}\/submit$/, async (route) => {
    const response = await route.fetch();
    replies.push(await response.json());
    await route.fulfill({ response });
  });
  const email = `${unique("adlead")}@gmail.com`;
  await visitor.goto(url.toString());
  // The Pixel's PageView has its own event id; the page sends the server copy with the same id (docs/FUNNELS.md).
  const pageView = await visitor.evaluate(() => (window as unknown as { asrPixelEvents?: [string, string][] }).asrPixelEvents?.find((e) => e[0] === "PageView")?.[1]);
  expect(pageView).toMatch(/^[0-9a-f-]{36}$/);
  await visitor.getByRole("button", { name: "Get it free" }).click();
  const form = visitor.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name*" }).fill("Kavya Raman");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 23456");
  await form.getByRole("textbox", { name: "Email*" }).fill(email);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  await visitor.waitForURL(/thank-you/);

  // (a) Every key is on the contact.
  const contact = await eventually(async () => (await db`select id, custom_fields as cf from contacts where sub_account_id = ${sub} and email = ${email}`)[0], "the contact");
  const cf = contact.cf as Record<string, string>;
  expect(cf).toMatchObject({ ...ad, fbclid: "TESTCLICK", first_utm_campaign: ad.utm_campaign, first_utm_adset: ad.utm_adset, first_utm_ad: ad.utm_ad, first_site_source_name: "fb" });
  expect(cf.fbc).toMatch(/^fb\.1\.\d+\.TESTCLICK$/);
  expect(cf.fbp).toMatch(/^fb\.1\.\d+\.\d+$/);
  // The landing page is kept exactly as the visitor arrived, query and all (the server records it on the app's own origin).
  expect(new URL(cf.landing_page_url!).pathname + new URL(cf.landing_page_url!).search).toBe(url.pathname + url.search);

  // (b) The reply gave the page the person's hashes (never the details) and a visitor key, and the page kept them.
  const reply = replies.at(-1)!;
  expect(reply.am).toMatchObject({ em: sha(email.toLowerCase()), ph: sha("919845023456"), fn: sha("kavya"), ln: sha("raman"), country: sha("in"), external_id: sha(contact.id as string) });
  expect(JSON.stringify(reply)).not.toContain(email);
  expect(reply.ak).toMatch(new RegExp(`^${sub}\\.${contact.id}\\.`));

  // (c) The automatic Lead: the browser's event id, and the person matched on the click, the browser and their details.
  const [submission] = await db`select tracking from form_submissions where contact_id = ${contact.id}`;
  const eventId = (submission!.tracking as Record<string, string>).event_id;
  const lead = await eventually(
    async () => {
      await tick();
      return (await sentTo("graph"))
        .filter((r) => r.method === "POST" && r.path.endsWith(`/${PIXEL}/events`))
        .map((r) => (r.body as { data: { event_name: string; event_id: string; user_data: Record<string, unknown> }[] }).data[0]!)
        .find((e) => e.event_name === "Lead" && e.event_id === eventId);
    },
    "the Lead event",
    45_000,
  );
  expect(lead.user_data).toMatchObject({ fbc: cf.fbc, fbp: cf.fbp, em: [sha(email.toLowerCase())], country: sha("in") });
  // external_id: the contact, and the browser's visitor id (the same person as their anonymous PageView).
  expect(lead.user_data.external_id).toEqual([sha(contact.id as string), sha(cf.visitor_id!)]);
  // The PageView's server copy: the Pixel's event id, the visitor id as external_id, IP and browser.
  const pv = await eventually(
    async () =>
      (await sentTo("graph"))
        .filter((r) => r.method === "POST" && r.path.endsWith(`/${PIXEL}/events`))
        .map((r) => (r.body as { data: { event_name: string; event_id: string; user_data: Record<string, unknown> }[] }).data[0]!)
        .find((e) => e.event_name === "PageView" && e.event_id === pageView),
    "the PageView's server copy",
    20_000,
  );
  expect(pv.user_data).toMatchObject({ external_id: [sha(cf.visitor_id!)] });
  expect(pv.user_data.client_ip_address).toBeTruthy();
  expect(pv.user_data.client_user_agent).toBeTruthy();
  const [log] = await db`select match_keys from meta_event_log where contact_id = ${contact.id} and event_name = 'Lead' and status = 'sent'`;
  expect(log!.match_keys).toEqual(expect.arrayContaining(["fbc", "fbp", "em", "ph", "fn", "ln", "country", "external_id", "client_ip_address", "client_user_agent"]));
  await ctx.close();
});
