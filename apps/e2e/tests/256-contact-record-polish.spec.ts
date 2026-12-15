import { expect, test } from "@playwright/test";
import { db, newWorkspace, openMemberPortal } from "./helpers";

// The contact page's polish (docs/CONTACTS.md "Contact page"): Email and WhatsApp are always in the header's quick
// actions (faded with the reason when they can't be used, also for a teammate's own contact), Tracking details starts
// closed with friendly first / latest touch cards and the raw values behind "Show technical details", and the phone
// tabs are a radio group that switches on a tap or an arrow key, with "Send an email" in the bottom bar's More.
test("contact record: email and WhatsApp actions, friendly tracking and phone tabs", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "RecordPolish");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const tracking = {
    first_utm_source: "instagram",
    first_utm_medium: "paid_social",
    first_utm_campaign: "Diwali sale",
    landing_page_url: "https://shop.e2e.test/offer?utm_source=instagram",
    initial_referrer: "https://l.instagram.com/",
    utm_source: "google",
    utm_medium: "cpc",
    utm_campaign: "Brand search",
    utm_ad: "Ad 7",
    utm_ad_id: "120210000000000003",
    placement: "Search",
    event_source_url: "https://shop.e2e.test/checkout",
    gclid: "gclid-raw-123",
    visitor_id: "visitor-raw-456",
    user_agent: "Mozilla/5.0 (Linux; Android 14) E2E",
    ip_address: "203.0.113.9",
  };
  const [c] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Polish", last_name: "Check", email: "polish.check@e2e.test", phone: "+919800000256", custom_fields: tracking })} returning id`;

  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const actions = page.getByTestId("quick-actions");
  // WhatsApp: no number connected, so it's faded and says why (hover and click).
  const wa = actions.getByRole("button", { name: "WhatsApp" });
  await expect(wa).toBeVisible();
  await expect(wa).toHaveAttribute("aria-disabled", "true");
  await wa.hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "No WhatsApp number is connected" })).toBeVisible();
  await wa.click({ force: true }); // aria-disabled: still clickable, it explains why
  await expect(page.getByText("No WhatsApp number is connected. Connect one under Conversations → Channels.").last()).toBeVisible();
  await expect(actions.getByRole("button", { name: "Email" })).toBeVisible();

  // Tracking details: closed at first; Lead & source has the one-line touches and "View all UTMs".
  const about = page.locator('[data-zone="about"]');
  await expect(about.getByText("instagram / paid_social / Diwali sale")).toBeVisible();
  await expect(about.getByText("google / cpc / Brand search")).toBeVisible();
  const details = page.getByTestId("tracking-details");
  await expect(details).toBeHidden();
  const header = about.getByRole("button", { name: /^Tracking details/ });
  await header.click();
  await expect(details).toBeVisible();
  const first = details.locator('[data-touch="first"]');
  // Every ad row is always there, "—" when Meta sent nothing for it.
  const row = (card: typeof first, label: string) => card.locator(`[data-touch-row="${label}"] dd`);
  await expect(row(first, "Source")).toHaveText("instagram");
  await expect(row(first, "Medium")).toHaveText("paid_social");
  await expect(row(first, "Campaign")).toHaveText("Diwali sale");
  for (const label of ["Ad set", "Ad", "Campaign ID", "Ad set ID", "Ad ID", "Placement"]) await expect(row(first, label)).toHaveText("—");
  await expect(first.getByRole("link", { name: /shop\.e2e\.test\/offer/ })).toHaveAttribute("rel", /noopener/);
  const latest = details.locator('[data-touch="latest"]');
  await expect(row(latest, "Source")).toHaveText("google");
  await expect(row(latest, "Medium")).toHaveText("cpc");
  await expect(row(latest, "Ad")).toHaveText("Ad 7");
  await expect(row(latest, "Ad ID")).toHaveText("120210000000000003");
  await expect(row(latest, "Placement")).toHaveText("Search");
  // Raw values only behind the toggle.
  const technical = page.getByTestId("tracking-technical");
  await expect(technical).toBeHidden();
  await expect(page.getByText("visitor-raw-456")).toBeHidden();
  const toggle = details.getByRole("button", { name: "Show technical details" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(technical).toBeVisible();
  await expect(technical).toContainText("visitor-raw-456");
  await expect(technical).toContainText("203.0.113.9");
  await details.getByRole("button", { name: "Hide technical details" }).click();
  await expect(technical).toBeHidden();
  await header.click();
  await expect(details).toBeHidden();
  // "View all UTMs" opens the group with everything in it.
  await about.getByRole("button", { name: "View all UTMs" }).click();
  await expect(technical).toBeVisible();
  await expect(technical).toContainText("gclid-raw-123");
  // Closed again on the next visit.
  await page.reload();
  await expect(page.getByTestId("tracking-details")).toBeHidden();

  // A teammate's own contact can be messaged: Email and WhatsApp are still there.
  // Opening the member portal makes the owner's own Team contact, as in the app.
  await page.goto(`/s/${subAccountId}/community`);
  const portal = await openMemberPortal(page);
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await portal.close();
  const [mate] = await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and team_user_id is not null`;
  expect(mate).toBeDefined();
  await page.goto(`/s/${subAccountId}/contacts/${mate!.id}`);
  await expect(actions.getByRole("button", { name: "Email" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "WhatsApp" })).toBeVisible();

  // On a phone: the tabs switch on a tap and with the arrow keys, and More has "Send an email".
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const sections = page.getByRole("radiogroup", { name: "Contact sections" });
  await expect(sections.getByRole("radio", { name: "Activity" })).toBeChecked();
  await sections.getByText("Details", { exact: true }).click();
  await expect(sections.getByRole("radio", { name: "Details" })).toBeChecked();
  await expect(page.locator('[data-zone="about"]')).toBeVisible();
  await expect(page.locator('[data-zone="activity"]')).toBeHidden();
  await expect(page).toHaveURL(/[?&]tab=details/);
  await page.keyboard.press("ArrowRight");
  await expect(sections.getByRole("radio", { name: "Overview" })).toBeChecked();
  await expect(page.locator('[data-zone="linked"]')).toBeVisible();
  await expect(page).toHaveURL(/[?&]tab=overview/);
  // The tab row and the bottom bar are solid (no backdrop blur).
  for (const el of [sections, page.getByTestId("contact-action-bar")]) {
    expect(await el.evaluate((e) => getComputedStyle(e).backdropFilter)).toMatch(/^(none|)$/);
  }
  // Tracking details on a phone: once, each value once (the cards' source, campaign and pages aren't repeated as raw
  // rows), and the raw rows stacked as label / value instead of a squeezed three-column table.
  await sections.getByText("Details", { exact: true }).click();
  await page.locator('[data-zone="about"]').getByRole("button", { name: "View all UTMs" }).click();
  await expect(page.getByTestId("tracking-details")).toHaveCount(1);
  await expect(page.locator('[data-section-key="tracking"]')).toHaveCount(1);
  const raw = page.getByTestId("tracking-touches");
  await expect(raw.locator('[data-field="utm_source"]')).toHaveCount(0);
  await expect(page.getByTestId("tracking-technical").locator('[data-field="landing_page_url"]')).toHaveCount(0);
  const gclid = raw.locator('[data-field="gclid"]');
  await expect(gclid).toContainText("gclid-raw-123");
  const [label, value] = await Promise.all([gclid.getByRole("rowheader").boundingBox(), gclid.getByText("gclid-raw-123").boundingBox()]);
  expect(value!.y).toBeGreaterThan(label!.y + label!.height - 1); // the value sits under its label
  expect(await raw.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await sections.getByText("Overview", { exact: true }).click();

  const bar = page.getByTestId("contact-action-bar");
  await expect(bar.getByRole("button", { name: "WhatsApp" })).toHaveAttribute("aria-disabled", "true");
  await bar.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: /Send an email/ })).toBeVisible();
});

// Before the page's JavaScript runs, the tabs already work: CSS shows the part whose radio is checked.
test("contact record: phone tabs switch without JavaScript", async ({ browser }) => {
  const setup = await browser.newPage();
  const { agencyId, subAccountId } = await newWorkspace(setup, "RecordNoJs");
  const [c] = await db<{ id: string }[]>`insert into contacts ${db({ agency_id: agencyId, sub_account_id: subAccountId, first_name: "No", last_name: "Script" })} returning id`;
  const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 }, storageState: await setup.context().storageState() });
  const page = await ctx.newPage();
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  await expect(page.locator('[data-zone="activity"]')).toBeVisible();
  await expect(page.locator('[data-zone="about"]')).toBeHidden();
  await page.getByRole("radiogroup", { name: "Contact sections" }).getByText("Details", { exact: true }).click();
  await expect(page.locator('[data-zone="about"]')).toBeVisible();
  await expect(page.locator('[data-zone="activity"]')).toBeHidden();
  await ctx.close();
  await setup.close();
});
