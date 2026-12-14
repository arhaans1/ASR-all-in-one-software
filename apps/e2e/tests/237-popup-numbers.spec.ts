import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/FUNNELS.md "Pop-up numbers": a visitor opens a live page's pop-up and sends its form; the page's tracker counts
// the opening and the conversion, and the editor's Pop-ups panel shows them for that pop-up.
test("pop-up numbers: openings and sent forms on the live page show in the editor's Pop-ups panel", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PopupNumbers");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href");
  const slug = new URL(optinUrl!, "http://x").pathname.split("/").filter(Boolean).at(-1)!;
  const [optin] = await db<{ id: string }[]>`select id from pages where sub_account_id = ${subAccountId} and slug = ${slug}`;

  // A visitor opens the opt-in pop-up, closes it, opens it again and sends the form.
  const visitor = await browser.newPage();
  await visitor.goto(optinUrl!);
  const cta = visitor.getByRole("button", { name: "Get it free" });
  await cta.click();
  const form = visitor.getByRole("dialog");
  await expect(form.getByRole("textbox", { name: "Email*" })).toBeVisible();
  await visitor.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await cta.click();
  await form.getByRole("textbox", { name: "Name*" }).fill("Priya Sharma");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 12346");
  await form.getByRole("textbox", { name: "Email*" }).fill(`${unique("popnum")}@gmail.com`);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  await visitor.waitForURL(/free-guide-thank-you/);
  await visitor.close();

  const rows = await eventually(async () => {
    const r = await db<{ popup_id: string; opens: number; converted: boolean }[]>`
      select popup_id, opens, converted from page_popup_visits where page_id = ${optin!.id}`;
    return r.length === 1 && r[0]!.opens === 2 && r[0]!.converted ? r : undefined;
  }, "the pop-up's openings and its sent form were counted");
  expect(rows).toEqual([{ popup_id: "main", opens: 2, converted: true }]);

  // The editor's Pop-ups panel shows them on the pop-up.
  await page.goto(`/s/${subAccountId}/pages/${optin!.id}`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Pop-ups" }).click();
  await expect(page.getByRole("dialog", { name: "Pop-ups" }).locator("[data-popup-numbers]").first()).toHaveText(
    "Last 30 days: opened for 1 person · 1 sent the form (100%)",
  );
});
