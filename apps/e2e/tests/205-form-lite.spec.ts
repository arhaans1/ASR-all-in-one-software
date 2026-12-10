import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// The light pop-up form (docs/FUNNELS.md "Speed"): the frame loads one small script, no Next.js app; it opens fast;
// it still submits with +91 and the visitor becomes a contact.
test("pop-up forms load the light form: small, fast, and they still submit", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "LiteForm");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Lite guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const [optin] = await db`select content->'popup'->>'formId' as form_id from pages where sub_account_id = ${subAccountId} and content->'popup'->>'formId' is not null`;
  const formId = optin!.form_id as string;

  const html = `<!doctype html><html><body><a href="#" data-asr-popup="${formId}">Join now</a><script src="${baseURL}/forms.js"></script></body></html>`;
  const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const { port } = site.address() as AddressInfo;
  try {
    // Nothing loads while the page itself loads; a click opens the form even before it was preloaded.
    const visitor = await browser.newPage({ viewport: { width: 390, height: 800 } });
    // Recorded as each request finishes (sizes come later), so a check right after the form shows can't miss one.
    const pending: Promise<{ url: string; bytes: number }>[] = [];
    visitor.on("requestfinished", (r) => {
      if (r.frame() === visitor.mainFrame() || !r.url().startsWith(baseURL!)) return;
      pending.push(r.sizes().then((s) => ({ url: r.url(), bytes: s.responseBodySize + s.responseHeadersSize }), () => ({ url: r.url(), bytes: 0 })));
    });
    await visitor.goto(`http://127.0.0.1:${port}/`);
    await expect(visitor.locator("iframe")).toHaveCount(0);
    const t0 = Date.now();
    await visitor.getByRole("link", { name: "Join now" }).click();
    const frame = visitor.frameLocator("[data-asr-popup-box] iframe");
    await expect(frame.getByRole("textbox", { name: "Email*" })).toBeVisible();
    const cold = Date.now() - t0;
    expect(cold).toBeLessThan(3000);

    // No Next.js chunks in the frame: the HTML and the light script. The phone data waits for the phone field.
    let fromFrame: { url: string; bytes: number }[] = [];
    const seen = async () => (fromFrame = await Promise.all(pending));
    await expect.poll(async () => (await seen()).filter((r) => /\/_asr\/form-lite\.[0-9a-f]{12}\.js$/.test(r.url)).length).toBe(1);
    expect(fromFrame.some((r) => r.url.includes("/_next/"))).toBe(false);
    expect(fromFrame.some((r) => r.url.includes("/_asr/phone-meta."))).toBe(false);
    const scripts = fromFrame.filter((r) => r.url.endsWith(".js")).reduce((n, r) => n + r.bytes, 0);
    expect(scripts).toBeLessThan(60 * 1024);

    // The form works: India by default, the number saved as +91, the visitor a contact.
    const email = `${unique("lite")}@gmail.com`;
    await expect(frame.getByText("+91").first()).toBeVisible();
    await frame.getByRole("textbox", { name: "Name*" }).fill("Asha Rao");
    await frame.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 12345");
    await expect.poll(async () => (await seen()).some((r) => r.url.includes("/_asr/phone-meta."))).toBe(true);
    await frame.getByRole("textbox", { name: "Email*" }).fill(email);
    await frame.getByRole("checkbox").check();
    await frame.getByRole("button", { name: "Send it to me" }).click();
    const contact = await eventually(async () => (await db`select first_name, phone from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
    expect(contact).toMatchObject({ first_name: "Asha", phone: "+919845012345" });

    // Preloaded on the first sign of life (here a mouse move), the form shows at once on click.
    const warm = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await warm.goto(`http://127.0.0.1:${port}/`);
    await warm.mouse.move(10, 10);
    await expect(warm.locator("iframe")).toHaveCount(1);
    await expect(warm.frameLocator("iframe").getByRole("textbox", { name: "Email*" })).toBeAttached();
    const t1 = Date.now();
    await warm.getByRole("link", { name: "Join now" }).click();
    await expect(warm.frameLocator("[data-asr-popup-box] iframe").getByRole("textbox", { name: "Email*" })).toBeVisible();
    const preloaded = Date.now() - t1;
    expect(preloaded).toBeLessThan(1000);
    console.log(`[form-lite] cold open ${cold} ms, preloaded open ${preloaded} ms, frame scripts ${(scripts / 1024).toFixed(1)} KB transferred; ${fromFrame.map((r) => `${new URL(r.url).pathname} ${(r.bytes / 1024).toFixed(1)} KB`).join(", ")}`);
    await visitor.close();
    await warm.close();
  } finally {
    site.close();
  }
});
