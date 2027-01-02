import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Browser, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { PAGES_APP_URL } from "../servers/env";
import { connectGateway, gatewayWindows, inWindow, lastWindow } from "./gateway-windows";
import { db, newWorkspace, unique } from "./helpers";

// The phone's Back button on a public page with a pop-up open (docs/FUNNELS.md "Back closes the pop-up"): it closes only
// the pop-up, a pop-up closed any other way never costs an extra press, and a page whose pop-up never opened is left alone.

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const field = (id: string, kind: string, label: string) => ({ id, kind, label, placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null });

async function newForm(subAccountId: string, settings: Record<string, unknown> = {}) {
  const [form] = await db<{ id: string }[]>`insert into forms (agency_id, sub_account_id, name, fields, settings)
    select agency_id, id, 'Opt-in', ${db.json([field("name", "first_name", "Your name"), field("email", "email", "Your email")])}, ${db.json({ validateLeads: false, ...settings } as never)} from sub_accounts where id = ${subAccountId} returning id`;
  return form!.id;
}

async function newPage(subAccountId: string, slug: string, content: Record<string, unknown>) {
  const body = db.json({ theme: {}, seo: { title: slug, description: "" }, ...content } as never);
  const [p] = await db<{ id: string }[]>`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
    select agency_id, id, ${slug}, ${slug}, ${body}, ${body}, now() from sub_accounts where id = ${subAccountId} returning id`;
  return p!.id;
}

const cta = (id: string, label: string, href: string) => ({ id, type: "cta", heading: `${label}?`, subheading: null, ctaLabel: label, ctaHref: href });
const text = (heading: string) => ({ id: "t1", type: "text", heading, body: "Read on." });

/** One press of Back, and time for a page change to begin. */
async function back(page: Page) {
  await page.goBack({ waitUntil: "commit", timeout: 3000 }).catch(() => null);
  await page.waitForTimeout(400);
}

/**
 * The same checks for every kind of pop-up: `from` is the page before, `url` the page with the pop-up, `open` taps its
 * button, `popup` is the pop-up on screen and `shut` its ×.
 */
async function backClosesOnlyThePopup(page: Page, o: { from: string; url: string; open: () => Promise<void>; popup: Locator; shut: () => Promise<void> }) {
  const arrive = async () => {
    await page.goto(o.from);
    await page.goto(o.url, { waitUntil: "networkidle" });
  };
  const stays = async () => {
    await expect(o.popup).toBeHidden();
    expect(page.url()).toBe(o.url);
    expect(await page.evaluate(() => (window as unknown as { same?: number }).same), "the same page, not loaded again").toBe(1);
  };
  const same = () => page.evaluate(() => void ((window as unknown as { same?: number }).same = 1));

  await test.step("Back closes the pop-up and stays; the next Back leaves", async () => {
    await arrive();
    await same();
    const before = await page.evaluate(() => history.length);
    await o.open();
    await expect(o.popup).toBeVisible();
    await back(page);
    await stays();
    // Opened again: the same once more.
    await o.open();
    await expect(o.popup).toBeVisible();
    await back(page);
    await stays();
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    await back(page);
    expect(page.url()).toBe(o.from);
  });

  await test.step("closed with ×, one Back leaves", async () => {
    await arrive();
    await same();
    await o.open();
    await expect(o.popup).toBeVisible();
    await o.shut();
    await expect(o.popup).toBeHidden();
    await page.waitForTimeout(300);
    await stays();
    await back(page);
    expect(page.url()).toBe(o.from);
  });

  await test.step("no pop-up opened: nothing changes", async () => {
    await arrive();
    expect(await page.evaluate(() => JSON.stringify(history.state) ?? "")).not.toMatch(/asrPopup|asrForm/);
    await back(page);
    expect(page.url()).toBe(o.from);
  });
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

const phone = async (browser: Browser) => (await browser.newContext(PHONE)).newPage();
const shell = (page: Page) => page.locator("[data-asr-popup-shell]");
const box = (page: Page | FrameLocator) => page.locator("[data-asr-popup-box]");

test("a built page's pop-up form: Back closes only the pop-up", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "BackForm");
  const formId = await newForm(subAccountId);
  await newPage(subAccountId, "start", { sections: [text("Start here")] });
  await newPage(subAccountId, "offer", { sections: [cta("c1", "Get the guide", "#popup"), text("Big offer")], popup: { formId, heading: "Get the guide", subheading: null } });
  const visitor = await phone(browser);
  const url = `${baseURL}/p/${subAccountId}/offer?utm_source=fb`;
  await backClosesOnlyThePopup(visitor, {
    from: `${baseURL}/p/${subAccountId}/start`,
    url,
    open: () => visitor.getByText("Get the guide", { exact: true }).first().tap(),
    popup: shell(visitor),
    shut: () => shell(visitor).getByRole("button", { name: "Close" }).tap(),
  });
  await visitor.context().close();
});

test("a pop-up that opens by itself, a form that goes on to the next page, and a reload with the pop-up open", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "BackMore");
  const base = `${baseURL}/p/${subAccountId}`;
  const formId = await newForm(subAccountId, { redirectUrl: `${base}/thanks` });
  await newPage(subAccountId, "start", { sections: [text("Start here")] });
  await newPage(subAccountId, "thanks", { sections: [text("Thank you page")] });
  await newPage(subAccountId, "offer", { sections: [cta("c1", "Get the guide", "#popup")], popup: { formId, heading: "The guide", subheading: null } });
  await newPage(subAccountId, "auto", { sections: [text("Big offer")], popup: { formId, heading: "The guide", subheading: null, autoOpen: "delay", autoDelay: 1 } });

  await test.step("opened by itself", async () => {
    const visitor = await phone(browser);
    await visitor.goto(`${base}/start`);
    await visitor.goto(`${base}/auto`);
    await expect(shell(visitor)).toBeVisible();
    await shell(visitor).getByRole("heading", { name: "The guide" }).tap();
    await back(visitor);
    await expect(shell(visitor)).toBeHidden();
    expect(visitor.url()).toBe(`${base}/auto`);
    await back(visitor);
    expect(visitor.url()).toBe(`${base}/start`);
    await visitor.context().close();
  });

  await test.step("opened by itself and never touched: Chrome on Android's own Back signal closes it", async () => {
    const visitor = await phone(browser);
    await visitor.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      Object.defineProperty(navigator, "userActivation", { value: { isActive: false, hasBeenActive: false } });
      w.CloseWatcher = class {
        onclose = null;
        destroy() {}
        constructor() {
          w.asrWatcher = this;
        }
      };
    });
    await visitor.goto(`${base}/auto`);
    await expect(shell(visitor)).toBeVisible();
    await visitor.evaluate(() => (window as unknown as { asrWatcher: { onclose: () => void } }).asrWatcher.onclose());
    await expect(shell(visitor)).toBeHidden();
    await expect.poll(() => visitor.evaluate(() => Boolean(history.state?.asrPopup))).toBe(false);
    await visitor.context().close();
  });

  await test.step("the form's next page, then Back: the page again, and one more Back leaves", async () => {
    const visitor = await phone(browser);
    await visitor.goto(`${base}/start`);
    await visitor.goto(`${base}/offer`);
    await visitor.getByText("Get the guide", { exact: true }).first().tap();
    await shell(visitor).getByLabel(/Your name/).fill("Ravi");
    await shell(visitor).getByLabel(/Your email/).fill(`${unique("back")}@gmail.com`);
    await shell(visitor).getByRole("button", { name: /submit|send/i }).tap();
    await visitor.waitForURL(`${base}/thanks*`);
    await back(visitor);
    await expect(visitor).toHaveURL(`${base}/offer`);
    await visitor.waitForLoadState();
    await visitor.waitForTimeout(1500);
    if (await shell(visitor).isVisible()) await back(visitor); // kept in memory as it was left: Back closes it first
    await back(visitor);
    expect(visitor.url()).toBe(`${base}/start`);
    await visitor.context().close();
  });

  await test.step("loaded again with the pop-up open, and closed then opened at once", async () => {
    const visitor = await phone(browser);
    await visitor.goto(`${base}/start`);
    await visitor.goto(`${base}/offer`);
    const open = () => visitor.getByText("Get the guide", { exact: true }).first().tap();
    await open();
    await expect(shell(visitor)).toBeVisible();
    await visitor.reload();
    await expect.poll(() => visitor.evaluate(() => Boolean(history.state?.asrPopup))).toBe(false);
    await open();
    await expect(shell(visitor)).toBeVisible();
    await visitor.evaluate(() => {
      document.querySelector<HTMLElement>('[data-asr-popup-shell] [aria-label="Close"]')!.click();
      setTimeout(() => document.querySelector<HTMLElement>('a[href="#popup"], [data-popup-open]')?.click(), 0);
    });
    await visitor.waitForTimeout(600);
    if (await shell(visitor).isVisible()) {
      await back(visitor);
      await expect(shell(visitor)).toBeHidden();
      expect(visitor.url()).toBe(`${base}/offer`);
    }
    await back(visitor);
    expect(visitor.url()).toBe(`${base}/start`);
    await visitor.context().close();
  });
});

test("pop-ups on HTML pages and other sites (forms.js): Back closes only the pop-up", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "BackScript");
  const formId = await newForm(subAccountId);
  const html = `<!doctype html><html><head><title>Offer</title><meta name="viewport" content="width=device-width"></head><body><h1>Offer</h1><button data-asr-popup="${formId}">Join now</button></body></html>`;
  await publishHtml(page, subAccountId, "Offer", "html-offer", html);
  await newPage(subAccountId, "start", { sections: [text("Start here")] });
  await newPage(subAccountId, "button", { sections: [cta("c1", "Join now", `#popup:${formId}`)] });
  const site = createServer((req, res) => void res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/" ? "<h1>Before</h1>" : html.replace("</body>", `<script src="${baseURL}/forms.js"></script></body>`)));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const other = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    for (const [name, origin, path, framed] of [
      ["the app's address", `${baseURL}/p/${subAccountId}`, "html-offer", false],
      ["the pages host", `${PAGES_APP_URL}/p/${subAccountId}`, "html-offer", true],
      ["a built page's button", `${baseURL}/p/${subAccountId}`, "button", false],
      ["another site", other, "offer", false],
    ] as const) {
      await test.step(name, async () => {
        const visitor = await phone(browser);
        const on = framed ? visitor.frameLocator("#asr-page") : visitor;
        await backClosesOnlyThePopup(visitor, {
          from: origin === other ? `${other}/` : `${origin}/start`,
          url: `${origin}/${path}`,
          open: () => on.getByText("Join now", { exact: true }).first().tap(),
          popup: box(on),
          shut: () => box(on).getByRole("button", { name: "Close" }).first().tap(),
        });
        await visitor.context().close();
      });
    }
  } finally {
    site.close();
  }
});

test("a Buy now pop-up: Back closes it, but never from under the payment window", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "BackBuy");
  await connectGateway(page, subAccountId, "razorpay");
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Coaching call");
  await dialog.getByLabel("Price", { exact: true }).fill("750");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db<{ id: string }[]>`select id from products where sub_account_id = ${subAccountId}`;
  await newPage(subAccountId, "start", { sections: [text("Start here")] });
  await newPage(subAccountId, "buy", { sections: [cta("c1", "Buy my call", "#popup:pp-buynow")], popups: [{ id: "pp-buynow", name: "Buy", formId: null, productId: product!.id, trigger: "click" }] });
  const buyer = await phone(browser);
  await gatewayWindows(buyer);
  const url = `${baseURL}/p/${subAccountId}/buy`;
  const open = () => buyer.getByText("Buy my call", { exact: true }).first().tap();
  await backClosesOnlyThePopup(buyer, { from: `${baseURL}/p/${subAccountId}/start`, url, open, popup: shell(buyer), shut: () => shell(buyer).getByRole("button", { name: "Close", exact: true }).tap() });

  await buyer.goto(url, { waitUntil: "networkidle" });
  await open();
  const email = `${unique("back")}@gmail.com`;
  await shell(buyer).getByLabel(/name/i).first().fill("Ravi Menon");
  await shell(buyer).getByLabel(/email/i).first().fill(email);
  await shell(buyer).getByRole("button", { name: "Pay ₹750.00" }).tap();
  await lastWindow(buyer);
  // Back with the payment window on top: still the same page, the window and the details.
  await back(buyer);
  expect(buyer.url()).toBe(url);
  await expect(inWindow(buyer, "Close")).toBeVisible();
  await inWindow(buyer, "Close").tap();
  await expect(shell(buyer).getByLabel(/email/i).first()).toHaveValue(email);
  // Closed: Back closes the pop-up again, and the page stays.
  await back(buyer);
  await expect(shell(buyer)).toBeHidden();
  expect(buyer.url()).toBe(url);
  // Paying still goes on to the return page.
  await open();
  await shell(buyer).getByLabel(/name/i).first().fill("Ravi Menon");
  await shell(buyer).getByLabel(/email/i).first().fill(email);
  await shell(buyer).getByRole("button", { name: "Pay ₹750.00" }).tap();
  await inWindow(buyer, "Pay").tap();
  await buyer.waitForURL(/\/pay\/return/);
  await buyer.context().close();
});
