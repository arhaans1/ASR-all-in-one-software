import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { db, newWorkspace, zoneLabel } from "./helpers";

// Visitors on a dark-mode phone: forms, pop-ups and the booking embed must keep their own (light) look.
test.use({ colorScheme: "dark" });

const color = (page: import("@playwright/test").Page | import("@playwright/test").Frame, selector: string, prop = "color") =>
  page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

test("forms keep their own theme on a dark-mode device; the Theme panel saves; Match page follows the host page", async ({ page, browser, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "Theme");
  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Enquiry");
  await page.getByRole("dialog").getByLabel("Accept responses right away").check();
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A new form in a pop-up frame on a dark-mode device: dark labels on a light box, transparent page behind it.
  const visitor = await browser.newPage({ colorScheme: "dark" });
  await visitor.goto(`/f/${formId}?embed=1&asr_popup=1`);
  await expect(visitor.locator("label.asr-label").first()).toBeVisible();
  expect(await color(visitor, "label.asr-label")).toBe("rgb(11, 11, 16)");
  expect(await color(visitor, "body", "background-color")).toBe("rgba(0, 0, 0, 0)");
  // Even when the visitor once picked the app's dark theme on this domain.
  await visitor.evaluate(() => localStorage.setItem("asr-theme", "dark"));
  await visitor.reload();
  expect(await color(visitor, "label.asr-label")).toBe("rgb(11, 11, 16)");
  // The hosted link too.
  await visitor.goto(`/f/${formId}`);
  expect(await color(visitor, "label.asr-label")).toBe("rgb(11, 11, 16)");

  // The Theme panel: dark style and an orange button, saved into the form's settings.
  await page.getByLabel("Style").selectOption("dark");
  await page.getByLabel("Button background colour").fill("#f4a300");
  await page.getByLabel("Corners").fill("6");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const [row] = await db`select settings->'theme' as theme from forms where id = ${formId}`;
  expect(row!.theme).toMatchObject({ preset: "dark", matchPage: false, buttonBg: "#f4a300", radius: 6 });

  await visitor.goto(`/f/${formId}?embed=1&asr_popup=1`);
  expect(await color(visitor, "label.asr-label")).toBe("rgb(244, 244, 245)");
  const submit = visitor.getByRole("button", { name: /Submit|Send|Next|Continue/ });
  expect(await submit.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(244, 163, 0)");
  expect(await submit.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("6px");

  // Match page: back to light with no button colour, then a website with the forms script opens the pop-up.
  await page.getByLabel("Style").selectOption("light");
  await page.getByRole("button", { name: "Reset button background" }).click();
  await page.getByRole("checkbox", { name: /Match page/ }).check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const [matched] = await db`select settings->'theme' as theme from forms where id = ${formId}`;
  expect(matched!.theme).toEqual({ preset: "light", matchPage: true, radius: 6 });

  // Another website (its own small server on 127.0.0.1) with the forms script and a pop-up button.
  const html = `<!doctype html><html><body style="margin:0;background:#0f4c5c;color:#fff;font-family:Georgia,serif">
    <h1 style="color:#fde68a">Free hair check</h1>
    <a href="#" data-asr-popup="${formId}" style="display:inline-block;background:#f4a300;color:#1b1200;padding:12px 20px;border-radius:10px">Book my spot</a>
    <script src="${baseURL}/forms.js"></script></body></html>`;
  const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const { port } = site.address() as AddressInfo;
  try {
    await visitor.goto(`http://127.0.0.1:${port}/`);
    await visitor.getByRole("link", { name: "Book my spot" }).click();
    const box = visitor.locator("[data-asr-popup-box]");
    await expect(box).toBeVisible();
    const frame = visitor.frameLocator("[data-asr-popup-box] iframe");
    const label = frame.locator("label.asr-label").first();
    await expect(label).toBeVisible();
    // The page's heading colour, its font and its main button; the box takes the page's background.
    await expect.poll(() => label.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(253, 230, 138)");
    expect(await label.evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Georgia");
    const popupSubmit = frame.getByRole("button", { name: /Submit|Send|Next|Continue/ });
    expect(await popupSubmit.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(244, 163, 0)");
    expect(await popupSubmit.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(27, 18, 0)");
    await expect.poll(() => box.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(15, 76, 92)");
  } finally {
    site.close();
  }
  await visitor.close();
});

test("the booking embed is transparent and light on a dark-mode device", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BookEmbed");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const visitor = await browser.newPage({ colorScheme: "dark" });
  await visitor.goto(`/book/${calendarId}?embed=1`);
  const tz = await visitor.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await expect(visitor.getByRole("button", { name: `Time zone: ${zoneLabel(tz)}. Change` })).toBeVisible();
  expect(await color(visitor, "body", "background-color")).toBe("rgba(0, 0, 0, 0)");
  expect(await color(visitor, "html", "background-color")).toBe("rgba(0, 0, 0, 0)");
  // Light tokens, not the app's dark ones.
  expect(await visitor.evaluate(() => document.documentElement.matches(":has([data-light-page])"))).toBe(true);
  await visitor.close();
});
