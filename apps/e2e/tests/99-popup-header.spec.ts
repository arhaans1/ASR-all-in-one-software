import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// A transparent "mega bundle" image, much larger than the pop-up, so it has to scale down.
const BUNDLE = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900"><rect x="100" y="80" width="1000" height="740" rx="40" fill="#f4a300"/></svg>`;
const SIZES = [
  { width: 375, height: 667 },
  { width: 1366, height: 768 },
];

/** The whole pop-up is on screen and nothing in it scrolls. */
async function expectFits(page: Page, box: Locator) {
  await expect
    .poll(async () => {
      const m = await box.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { overflow: el.scrollHeight - el.clientHeight, top: r.top, bottom: r.bottom, vh: window.innerHeight };
      });
      return m.overflow <= 1 && m.top >= 0 && m.bottom <= m.vh + 1;
    }, { message: "the pop-up fits without scrolling" })
    .toBe(true);
  // The image shrank to make room but is still there.
  const img = box.locator("img[data-asr-popup-image]");
  const h = await img.evaluate((el) => el.getBoundingClientRect().height);
  expect(h).toBeGreaterThanOrEqual(48);
}

test("the CTA pop-up shows title, bundle image, kicker and offer above the themed form, fitting phones and laptops", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "PopHead");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Hair guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);

  // The opt-in page's pop-up gets the header (as set_page_popup would); the form is dark with its own price.
  const [optin] = await db`select id, content->'popup'->>'formId' as form_id from pages where sub_account_id = ${subAccountId} and content->'popup'->>'formId' is not null`;
  const formId = optin!.form_id as string;
  const header = { heading: "Hair Growth Blueprint", image: "https://img.e2e.test/bundle.svg", price: "1999", subheading: null };
  await db`update pages set content = jsonb_set(content, '{popup}', (content->'popup') || ${db.json(header)}) where id = ${optin!.id}`;
  await db`update forms set settings = settings || ${db.json({ theme: { preset: "dark", matchPage: false }, popup: { price: "2999" } })} where id = ${formId}`;
  await page.reload();
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = (await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href"))!;

  for (const size of SIZES) {
    // Funnel page (the page's own pop-up): the page's price wins over the form's.
    const visitor = await browser.newPage({ viewport: size });
    await visitor.route("https://img.e2e.test/bundle.svg", (r) => r.fulfill({ contentType: "image/svg+xml", body: BUNDLE }));
    await visitor.goto(optinUrl);
    await visitor.getByRole("button", { name: "Get it free" }).click();
    const sheet = visitor.locator("[data-asr-popup-shell]");
    await expect(sheet.getByRole("heading", { name: "Hair Growth Blueprint" })).toBeVisible();
    const head = sheet.locator("[data-asr-popup-header]");
    await expect(head).toHaveText(/^Hair Growth Blueprint\s*Take your next step\s*Get Hair Growth Blueprint for ₹1,999$/);
    await expect(sheet.locator("img[data-asr-popup-image]")).toHaveJSProperty("complete", true);
    expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(11, 11, 16)");
    await expect(sheet.getByRole("textbox", { name: "Email*" })).toBeVisible();
    await expectFits(visitor, sheet);
    await visitor.close();
  }

  // Any other site with the forms script: the button's attributes, the form's price filling the gap.
  const html = `<!doctype html><html><body style="margin:0;font-family:Georgia,serif">
    <a href="#" data-asr-popup="${formId}" data-asr-popup-title="Hair Growth Blueprint" data-asr-popup-image="/bundle.svg">Join now</a>
    <script src="${baseURL}/forms.js"></script></body></html>`;
  const site = createServer((req, res) => (req.url === "/bundle.svg" ? res.writeHead(200, { "content-type": "image/svg+xml" }).end(BUNDLE) : res.writeHead(200, { "content-type": "text/html" }).end(html)));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const { port } = site.address() as AddressInfo;
  try {
    for (const size of SIZES) {
      const visitor = await browser.newPage({ viewport: size });
      await visitor.goto(`http://127.0.0.1:${port}/`);
      await visitor.getByRole("link", { name: "Join now" }).click();
      const box = visitor.locator("[data-asr-popup-box]");
      const head = box.locator("[data-asr-popup-header]");
      // The form's own header (price) arrives from the frame and fills in the offer line.
      await expect(head).toHaveText(/^Hair Growth Blueprint\s*Take your next step\s*Get Hair Growth Blueprint for ₹2,999$/);
      const frame = visitor.frameLocator("[data-asr-popup-box] iframe");
      await expect(frame.getByRole("textbox", { name: "Email*" })).toBeVisible();
      // One colour: the box takes the form's background; the frame is see-through (no white frame).
      await expect.poll(() => box.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(11, 11, 16)");
      expect(await frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
      await expect(box.locator("img[data-asr-popup-image]")).toHaveJSProperty("complete", true);
      await expectFits(visitor, box);
      await visitor.close();
    }
  } finally {
    site.close();
  }
});
