import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

test("share links have a QR code with PNG and SVG downloads: a form's link and a funnel page's address", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "QR");

  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Yoga Enquiry");
  await page.getByRole("dialog").getByLabel("Accept responses right away").check();
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.getByRole("button", { name: 'QR code for "Yoga Enquiry"' }).click();
  const dialog = page.getByRole("dialog", { name: "QR code" });
  const img = dialog.locator("img[data-qr-code]");
  await expect(img).toBeVisible();
  expect(await img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1024);
  await expect(dialog.getByText(new RegExp(`/f/${formId}$`))).toBeVisible();

  const [png] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("link", { name: "PNG" }).click()]);
  expect(png.suggestedFilename()).toBe("yoga-enquiry-qr.png");
  const [svg] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("link", { name: "SVG" }).click()]);
  expect(svg.suggestedFilename()).toBe("yoga-enquiry-qr.svg");
  expect(await dialog.getByRole("link", { name: "SVG" }).getAttribute("href")).toContain(encodeURIComponent("<svg"));
  await page.keyboard.press("Escape");

  // Funnel pages have one next to their address.
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Hair guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: /^QR code for "/ }).first().click();
  await expect(page.getByRole("dialog", { name: "QR code" }).locator("img[data-qr-code]")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "QR code" }).getByText(new RegExp(`/p/${subAccountId}/`))).toBeVisible();
});

test("agency menu links: the owner adds one in Settings and it shows in the client account's menu, in a new tab or inside the app", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Links");
  await page.goto(`/agency/${agencyId}/settings`);
  await page.getByRole("button", { name: "Add link" }).click();
  let dialog = page.getByRole("dialog", { name: "Add a menu link" });
  await dialog.getByLabel("Name in the menu").fill("Help desk");
  await dialog.getByRole("textbox", { name: /^Link/ }).fill("https://example.com/help?account={{account.id}}");
  await dialog.getByRole("button", { name: "Add link" }).click();
  await expect(page.locator("[data-menu-links]")).toContainText("Help desk");

  await page.getByRole("button", { name: "Add link" }).click();
  dialog = page.getByRole("dialog", { name: "Add a menu link" });
  await dialog.getByLabel("Name in the menu").fill("Reports");
  await dialog.getByRole("textbox", { name: /^Link/ }).fill("https://example.com/");
  await dialog.getByLabel("Opens", { exact: true }).selectOption("embed");
  await dialog.getByRole("radio", { name: "Only these accounts" }).check();
  await dialog.getByRole("checkbox", { name: "Links Clinic" }).check();
  await dialog.getByRole("button", { name: "Add link" }).click();
  await expect(page.locator("[data-menu-links]")).toContainText("Links Clinic");

  await page.goto(`/s/${subAccountId}`);
  const help = page.getByRole("link", { name: /Help desk/ }).first();
  await expect(help).toHaveAttribute("href", `https://example.com/help?account=${subAccountId}`);
  await expect(help).toHaveAttribute("target", "_blank");
  await page.getByRole("link", { name: "Reports" }).first().click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/links/[0-9a-f-]{36}$`));
  await expect(page.locator("iframe[data-menu-link]")).toHaveAttribute("src", "https://example.com/");
  await expect(page.getByRole("link", { name: /Open in a new tab/ })).toHaveAttribute("href", "https://example.com/");
});
