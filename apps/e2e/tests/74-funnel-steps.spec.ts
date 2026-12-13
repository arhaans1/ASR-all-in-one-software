import { expect, test, type Browser, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

/** Opts in on the funnel's live opt-in page and returns the page the form sent the visitor to. */
async function optIn(browser: Browser, optinUrl: string) {
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(optinUrl);
  await visitor.getByRole("button", { name: "Get it free" }).click();
  const form = visitor.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name*" }).fill("Kavya Iyer");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 77777");
  await form.getByRole("textbox", { name: "Email*" }).fill(`${unique("kavya")}@gmail.com`);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  await visitor.waitForURL((u) => u.href !== optinUrl);
  return visitor;
}

const steps = (page: Page) => page.locator("ol[data-steps] > li");
const panel = (page: Page, name: string) => page.locator(`[data-step-panel="${name}"]`);
/** The step card's ⋯ menu. */
async function stepMenu(page: Page, name: string, item: string) {
  await steps(page).filter({ hasText: name }).getByRole("button", { name: `More actions for "${name}"` }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

async function addStep(page: Page, kind: "Blank page" | "Outside link", name: string, opts: { url?: string; after?: string } = {}) {
  await page.getByRole("button", { name: "Add step" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a step" });
  await dialog.getByLabel(kind).check();
  await dialog.getByLabel("Name").fill(name);
  if (opts.url) await dialog.getByLabel(/^Link/).fill(opts.url);
  if (opts.after) await dialog.getByLabel("Place it after").selectOption({ label: opts.after });
  await dialog.getByRole("button", { name: "Add step" }).click();
  return dialog;
}

test("Funnel steps: a page added to a live funnel waits until published, then forms send people there; rename, new address (old one redirects), reorder, outside links, remove", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Steps");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelUrl = page.url();
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = (await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href"))!;
  const names = await steps(page).locator("[data-step-name]").allTextContents();
  expect(names.length).toBeGreaterThanOrEqual(2);
  const [optinStep, thankYouStep] = names as [string, string];

  // A blank page after the opt-in: a draft, so the form still goes to the thank-you page.
  await addStep(page, "Blank page", "Bonus video", { after: `1. ${optinStep}` });
  await expect(page.getByText("Page added as a draft. Edit it, then publish.")).toBeVisible();
  const bonus = steps(page).nth(1);
  await expect(bonus).toContainText("Bonus video");
  await expect(bonus).toContainText("Draft");
  // Not live yet: "open live" is off (with a tooltip); edit and preview open in new tabs; the address can be copied.
  await expect(bonus.getByLabel('"Bonus video" isn\'t live yet')).toHaveAttribute("title", /publish the page first/);
  await expect(bonus.getByRole("link", { name: 'Preview "Bonus video" in a new tab' })).toHaveAttribute("target", "_blank");
  await expect(bonus.getByRole("link", { name: 'Edit "Bonus video" in a new tab' })).toHaveAttribute("target", "_blank");
  await expect(bonus.getByRole("button", { name: 'Copy the address of "Bonus video"' })).toBeVisible();
  expect((await optIn(browser, optinUrl)).url()).toContain("thank-you");

  // Published: the opt-in form now sends people to it.
  await bonus.locator("[data-step-name]").click();
  await panel(page, "Bonus video").getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Page published. Forms now send people here when it's their next step.")).toBeVisible();
  await expect(panel(page, "Bonus video")).toContainText("Published");
  await expect(bonus.getByRole("link", { name: 'Open the page "Bonus video" in a new tab' })).toHaveAttribute("target", "_blank");
  const v2 = await optIn(browser, optinUrl);
  await expect(v2).toHaveURL(/bonus-video$/);
  await expect(v2.getByRole("heading", { name: "Bonus video" })).toBeVisible();
  const oldBonusUrl = v2.url();

  // Another page's address is refused; a new one works and the old address sends visitors on (308).
  const thankYouSlug = (await steps(page).nth(2).locator("span.font-mono").textContent())!.replace(/^\//, "");
  await bonus.getByRole("button", { name: 'Change the address of "Bonus video"' }).click();
  await expect(bonus.getByText(/will send visitors to the new one \(308\)/)).toBeVisible();
  const address = page.getByLabel("Web address");
  await address.fill(thankYouSlug);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`/${thankYouSlug} is already used by the page`)).toBeVisible();
  await address.fill("Free Bonus!");
  await expect(address).toHaveValue("free-bonus-");
  await address.fill("free-bonus");
  await address.press("Enter");
  await expect(page.getByText("Address changed. The old one now sends visitors here.")).toBeVisible();
  await expect(bonus.locator("span.font-mono")).toHaveText("/free-bonus");
  const res = await page.request.get(oldBonusUrl, { maxRedirects: 0 });
  expect(res.status()).toBe(308);
  expect(res.headers()["location"]).toMatch(/\/free-bonus$/);
  expect((await optIn(browser, optinUrl)).url()).toMatch(/\/free-bonus$/);

  // Renamed, then moved below the thank-you page: the opt-in form goes to the thank-you page again.
  await page.getByRole("button", { name: 'Rename "Bonus video"' }).click();
  await page.getByLabel("Step name").fill("Bonus training");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: 'Rename "Bonus training"' })).toBeVisible();
  await stepMenu(page, "Bonus training", "Move down");
  await expect(steps(page).nth(2)).toContainText("Bonus training");
  await expect(steps(page).nth(1)).toContainText(thankYouStep);
  expect((await optIn(browser, optinUrl)).url()).toContain(thankYouSlug);

  // An outside link: http:// is refused, https:// is added; its link can be changed to a funnel field.
  const dialog = await addStep(page, "Outside link", "WhatsApp group", { url: "http://chat.example.com/x" });
  await expect(page.getByText("Use a full https:// link, or a funnel field such as {{funnel.offer_link}}")).toBeVisible();
  await dialog.getByLabel(/^Link/).fill("https://chat.whatsapp.com/abc123");
  await dialog.getByRole("button", { name: "Add step" }).click();
  await expect(page.getByText("Link step added.")).toBeVisible();
  const link = steps(page).filter({ hasText: "WhatsApp group" });
  await expect(link).toContainText("chat.whatsapp.com/abc123");
  await link.locator("[data-step-name]").click();
  await panel(page, "WhatsApp group").getByRole("button", { name: "Edit link" }).click();
  await page.getByLabel("Link", { exact: true }).fill("{{funnel.whatsapp_group_link}}");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel(page, "WhatsApp group").getByRole("button", { name: "Edit link" })).toBeVisible();

  // Removing the bonus step: nothing points at it any more; its page stays under Pages, still live.
  await stepMenu(page, "Bonus training", "Remove or delete…");
  const confirm = page.getByRole("dialog", { name: 'Remove "Bonus training" from the funnel?' });
  await expect(confirm.getByText("Nothing else points at this step. The funnel's forms move on to the next step.")).toBeVisible();
  await confirm.getByRole("button", { name: "Remove step" }).click();
  await expect(page.getByText("Step removed.")).toBeVisible();
  await expect(steps(page).filter({ hasText: "Bonus training" })).toHaveCount(0);
  const kept = await db<{ title: string; published: boolean }[]>`select title, published_at is not null as published from pages where sub_account_id = ${subAccountId} and slug = 'free-bonus'`;
  expect(kept).toEqual([{ title: "Free guide: Bonus video", published: true }]);

  // The delivery page: the opt-in form's own "next step" is re-pointed, so nothing else is listed; "Keep it" keeps it.
  await page.goto(funnelUrl);
  await stepMenu(page, thankYouStep, "Remove or delete…");
  const keep = page.getByRole("dialog", { name: `Remove "${thankYouStep}" from the funnel?` });
  await expect(keep.getByText("Nothing else points at this step. The funnel's forms move on to the next step.")).toBeVisible();
  await keep.getByRole("button", { name: "Keep it" }).click();
  await expect(keep).toBeHidden();
  await expect(steps(page).filter({ hasText: thankYouStep })).toHaveCount(1);
});
