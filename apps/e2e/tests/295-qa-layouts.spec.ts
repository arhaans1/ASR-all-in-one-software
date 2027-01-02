import { expect, test, type Browser, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * The pages the 20 Dec 2026 end-to-end report found too wide for a phone (rows 13–29): at 360 and 390 px none of them
 * may scroll sideways, and the long tab rows keep the open tab in view. SHOTS=<dir> saves a screenshot of each.
 */
async function phoneAs(browser: Browser, email: string, width: number) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto("/login?method=password");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}

async function expectFits(page: Page, url: string, shot: string) {
  await page.goto(url);
  // With a limit: without one a page that keeps asking for something would hold the whole test until it times out.
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  const { scroll, width, widest } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    let widest = "";
    let right = width;
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > right + 1) [right, widest] = [r.right, `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)}`];
    }
    return { scroll: document.documentElement.scrollWidth, width, widest };
  });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${width}-${shot}.png`, fullPage: true });
  expect(scroll, `${url} is ${scroll}px wide on a ${width}px screen (widest: ${widest})`).toBeLessThanOrEqual(width);
}

test("phone layouts from the 20 Dec report fit 360 and 390 px screens", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { email, agencyId, subAccountId } = await newWorkspace(page, "Narrow");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };

  // Data for the tables: products and a coupon, a course with a student, an email conversation and a webinar.
  const [product] = await db<{ id: string }[]>`insert into products ${db({ ...ids, name: "Smile makeover masterclass with lifetime access", amount: 199900 })} returning id`;
  await db`insert into products ${db({ ...ids, name: "Whitening kit", amount: 99900 })}`;
  await db`insert into coupons ${db({ ...ids, code: "NEWYEAR50", kind: "percent", value: 50, product_ids: [product!.id] })}`;
  const [course] = await db<{ id: string }[]>`insert into courses ${db({ ...ids, title: "Aligner basics for busy dentists", status: "published" })} returning id`;
  const [contact] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Meenakshi", last_name: "Sundaram-Venkataraman", email: "meenakshi.sundaram.venkataraman@example.com" })} returning id`;
  await page.goto(`/s/${subAccountId}/learning/courses/${course!.id}?tab=students`);
  await page.getByLabel("Email").fill("arjun.rao@example.com");
  await page.getByLabel("Name").fill("Arjun Rao");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText("Arjun Rao")).toBeVisible();
  const [conversation] = await db<{ id: string }[]>`insert into conversations ${db({ ...ids, contact_id: contact!.id, last_message_preview: "Can I move my appointment?" })} returning id`;
  await db`insert into messages ${db({ ...ids, conversation_id: conversation!.id, channel: "email", direction: "inbound", body: "Can I move my appointment to Friday evening?" })}`;
  const [webinar] = await db<{ id: string }[]>`insert into webinars ${db({ ...ids, title: "Smile makeover masterclass", kind: "live", timezone: "Asia/Kolkata", starts_at: new Date(Date.now() + 7 * 86_400_000), duration_minutes: 60 })} returning id`;

  const s = `/s/${subAccountId}`;
  const a = `/agency/${agencyId}`;
  // The agency's Library folders (Client delivery's name boxes, row 17) and a page for the builder (row 20).
  await page.goto(`${a}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByLabel("Tab name").first()).toBeVisible();
  await page.goto(`${s}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  await page.getByRole("dialog").getByRole("radio", { name: "Start blank" }).click();
  await page.getByRole("dialog").getByLabel("Page name").fill("Smile offer");
  await page.getByRole("dialog").getByLabel("Web address").fill("smile-offer");
  await page.getByRole("dialog").getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const pages: [string, string][] = [
    [`${a}/meta-ads`, "13-agency-meta-ads"],
    [`${a}/reports`, "14-agency-reports"],
    [`${a}/revenue`, "15-agency-revenue"],
    [`${a}/usage`, "16-agency-usage"],
    [`${a}/client-delivery`, "17-client-delivery"],
    [`${s}/learning/courses/${course!.id}?tab=progress`, "18-course-progress"],
    [`${s}/learning/courses/${course!.id}?tab=students`, "18-course-students"],
    [`${s}/social`, "19-social"],
    [`${s}/pages/${pageId}?builder=new`, "20-builder"],
    [`${s}/payments`, "21-payments"],
    [`${s}/dashboard/project`, "22-23-project-overview"],
    [`${s}/payments/revenue`, "21-payments-revenue"],
    [`${s}/learning`, "24-learning"],
    [`${s}/learning/members`, "25-members"],
    [`${s}/learning/analytics`, "26-analytics"],
    [`${s}/conversations?c=${conversation!.id}`, "27-conversation"],
    [`${s}/webinars/${webinar!.id}`, "28-webinar"],
    [`${s}/media`, "29-library"],
  ];
  for (const width of [360, 390]) {
    const phone = await phoneAs(browser, email, width);
    for (const [url, shot] of pages) await expectFits(phone, url, shot);

    // Client delivery's folder names get a line of their own (row 17).
    await phone.goto(`${a}/client-delivery`);
    expect((await phone.getByLabel("Tab name").first().boundingBox())!.width).toBeGreaterThan(width * 0.6);

    // The page builder starts with its panel closed on a phone and says it's best on a computer (row 20).
    await phone.goto(`${s}/pages/${pageId}?builder=new`);
    await expect(phone.getByTestId("builder-phone-note")).toBeVisible();
    await expect(phone.getByRole("complementary", { name: "Add" })).toHaveCount(0);

    // The social planner opens on the list on a phone (row 19).
    await phone.goto(`${s}/social`);
    await phone.waitForURL(/view=list/);

    // The open tab of a long tab row is scrolled into view (row 24).
    await phone.goto(`${s}/learning/branding`);
    const active = phone.getByRole("navigation", { name: "Courses & Community" }).locator('[aria-current="page"]');
    await expect(active).toBeInViewport();

    // A conversation's Subject box gets a full row (row 27), and the page header makes room for the thread.
    await phone.goto(`${s}/conversations?c=${conversation!.id}`);
    await phone.getByLabel("Send as").selectOption("email");
    const subject = await phone.getByLabel("Subject").boundingBox();
    expect(subject!.width).toBeGreaterThan(width * 0.7);
    await expect(phone.getByRole("heading", { name: "Conversations", level: 1 })).toBeHidden();
    await phone.context().close();
  }

  // On a computer the Courses & Community tabs wrap instead of cutting "Settings" off (row 24), and the members table
  // keeps the counts behind "All columns" (row 25).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${s}/learning`);
  const tabs = page.getByRole("navigation", { name: "Courses & Community" });
  const box = (await tabs.boundingBox())!;
  for (const link of await tabs.getByRole("link").all()) {
    const r = (await link.boundingBox())!;
    expect(r.x + r.width, `${await link.textContent()} is cut off`).toBeLessThanOrEqual(box.x + box.width + 1);
  }
  await page.goto(`${s}/learning/members`);
  await expect(page.getByRole("columnheader", { name: "Watch time" })).toHaveCount(0);
  await page.getByTestId("members-all-columns").click();
  await expect(page.getByRole("columnheader", { name: "Watch time" })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("asr:members-all-columns"));
});
