import { expect, test, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

async function createFunnel(page: Page, subAccountId: string, kind: RegExp, name: string) {
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: kind }).click();
  await page.getByLabel("Funnel name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  return /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

const steps = (page: Page) => page.locator("ol[data-steps] > li");

test("Lead generation funnel: opt-in form on the page → download page, tagged contact in the pipeline, lead magnet emailed", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "LeadGen");
  const funnelId = await createFunnel(page, subAccountId, /^Lead generation/, "Free checklist");
  await expect(steps(page)).toHaveCount(2);
  await expect(steps(page).nth(0)).toContainText("Opt-in page");
  await expect(steps(page).nth(1)).toContainText("Thank-you / download page");

  // The lead magnet: any https link (or a Library file); the delivery email is on by default.
  await page.goto(`/s/${subAccountId}/funnels/${funnelId}?tab=settings`);
  await page.getByLabel("Lead magnet link").fill("https://example.com/checklist.pdf");
  await expect(page.getByLabel(/Email the lead magnet/)).toBeChecked();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Funnel settings saved.")).toBeVisible();

  // No placeholder copy in its messages, but its pages still have the template's [bracket placeholders]: publishing
  // lists each page first, and goes ahead once confirmed.
  await page.goto(`/s/${subAccountId}/funnels/${funnelId}`);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  const check = page.getByRole("dialog", { name: "Finish the placeholder text first" });
  await expect(check.getByText(/^Page “Opt-in page”: \[/)).toBeVisible();
  await expect(check.getByText(/^Automation/)).toHaveCount(0);
  await check.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = (await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href"))!;

  // A visitor fills the form on the page itself and lands on the download page.
  const visitor = await (await browser.newContext()).newPage();
  const email = `${unique("lead")}@gmail.com`;
  await visitor.goto(optinUrl);
  await visitor.getByRole("link", { name: "Get it free" }).click();
  await visitor.getByRole("textbox", { name: "Name*" }).fill("Meera Nair");
  await visitor.getByRole("textbox", { name: "Phone*" }).fill("98450 55555");
  await visitor.getByRole("textbox", { name: "Email*" }).fill(email);
  await visitor.getByRole("checkbox").check();
  await visitor.getByRole("button", { name: "Get instant access" }).click();
  await visitor.waitForURL(/free-checklist-thank-you/);
  await expect(visitor.getByRole("link", { name: "Download now" })).toHaveAttribute("href", "https://example.com/checklist.pdf");

  // The contact is tagged and in the funnel's pipeline at "New lead"; the lead magnet is emailed.
  const contact = await eventually(async () => (await db`select id, tags from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  expect(contact.tags).toContain("fn-lg-lead");
  const [enrollment] = await db`select w.name from workflow_enrollments e join workflows w on w.id = e.workflow_id where e.contact_id = ${contact.id}`;
  expect(enrollment).toMatchObject({ name: "Free checklist: Lead form submitted" });
  await tick();
  const deal = await eventually(
    async () => (await db`select s.name from opportunities o join pipeline_stages s on s.id = o.stage_id where o.contact_id = ${contact.id}`)[0],
    "the deal",
  );
  expect(deal).toEqual({ name: "New lead" });
  const emailed = await eventually(async () => (await sentTo("ses")).find((r) => JSON.stringify(r.body).includes(email)), "the delivery email");
  expect(JSON.stringify(emailed.body)).toContain("https://example.com/checklist.pdf");
});

test("Start from scratch funnel: add typed pages (starter layout, blank, copy), duplicate, drag to reorder, remove every step", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Scratch");
  const funnelId = await createFunnel(page, subAccountId, /^Start from scratch/, "Diwali launch");
  await expect(page.getByTestId("funnel-no-steps")).toBeVisible();

  const add = async (type: string, start: RegExp, name?: string) => {
    const before = await steps(page).count();
    await page.getByRole("button", { name: "Add step" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a step" });
    await dialog.getByLabel("Page type", { exact: true }).selectOption({ label: type });
    if (name) await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel(start).check();
    await dialog.getByRole("button", { name: "Add step" }).click();
    // Adding steps back to back stacks the toasts, so any one of them will do.
    await expect(page.getByText("Page added as a draft. Edit it, then publish.").first()).toBeVisible();
    await expect(dialog).toBeHidden();
    // Wait for the list to show the new step, so the next one is placed after it.
    await expect(steps(page)).toHaveCount(before + 1);
  };

  // An opt-in page from its starter layout: it gets the funnel's own address and a form section.
  await add("Opt-in page", /Starter layout/);
  await expect(steps(page)).toHaveCount(1);
  await expect(steps(page).nth(0)).toContainText("Opt-in page");
  await expect(steps(page).nth(0).locator("span.font-mono")).toHaveText("/diwali-launch");
  const [optin] = await db<{ sections: { type: string }[] }[]>`
    select p.content -> 'sections' as sections from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${funnelId}`;
  expect(optin!.sections.map((s) => s.type)).toContain("form");

  // A sales page that's a copy of the opt-in page, then a blank thank-you page.
  await add("Sales page", /A copy of one of your pages/, "Offer page");
  await add("Thank-you page", /Blank page/);
  await expect(steps(page)).toHaveCount(3);
  await expect(steps(page).nth(1)).toContainText("Offer page");
  await steps(page).nth(1).locator("[data-step-name]").click();
  await expect(page.locator('[data-step-panel="Offer page"]')).toContainText("Sales page");

  // Duplicate: the copy goes right after it, as a draft.
  await steps(page).nth(1).getByRole("button", { name: 'More actions for "Offer page"' }).click();
  await page.getByRole("menuitem", { name: "Duplicate step" }).click();
  await expect(page.getByText("Step duplicated: the copy is a draft page.")).toBeVisible();
  await expect(steps(page).nth(2)).toContainText("Offer page (copy)");
  await expect(steps(page)).toHaveCount(4);

  // Drag the thank-you page to the top.
  await steps(page).nth(3).dragTo(steps(page).nth(0));
  await expect(steps(page).nth(0)).toContainText("Thank-you page");
  const order = await db<{ name: string }[]>`select name from funnel_steps where funnel_id = ${funnelId} order by position`;
  expect(order.map((s) => s.name)).toEqual(["Thank-you page", "Opt-in page", "Offer page", "Offer page (copy)"]);

  // Every step can be removed (the pages stay under Pages); the funnel is empty again.
  for (const name of ["Thank-you page", "Opt-in page", "Offer page", "Offer page (copy)"]) {
    await steps(page).filter({ hasText: name }).first().getByRole("button", { name: `More actions for "${name}"` }).click();
    await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
    const confirm = page.getByRole("dialog", { name: `Remove "${name}" from the funnel?` });
    await confirm.getByRole("button", { name: /Remove (step|anyway)/ }).click();
    await expect(confirm).toBeHidden();
  }
  await expect(page.getByTestId("funnel-no-steps")).toBeVisible();
  const kept = await db`select count(*)::int as n from pages where sub_account_id = ${subAccountId} and slug like 'diwali-launch%'`;
  expect(kept[0]!.n).toBe(4);
});
