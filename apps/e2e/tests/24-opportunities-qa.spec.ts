import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("opportunities: Add deal shows the card at once, one open deal per contact unless allowed, every stage fits on a wide screen, drag announcements use names", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Deals");
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const contactDialog = page.getByRole("dialog");
  await contactDialog.getByLabel("First name").fill("Anita");
  await contactDialog.getByRole("button", { name: "Add contact" }).click();
  await expect(contactDialog).toBeHidden();

  // Wide screen: the board uses the full width, so the last stage isn't cut off.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/s/${subAccountId}/opportunities`);
  const last = page.getByRole("region", { name: "Negotiation" });
  const box = (await last.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1920);

  // A slow server (prod took 5-6 s): the card still appears straight away, then is saved.
  await page.route("**/opportunities**", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 4000));
    await route.continue();
  });
  const addDeal = async (title: string) => {
    await page.getByRole("button", { name: "Add deal" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Deal name").fill(title);
    await dialog.getByLabel("Contact").selectOption({ label: "Anita" });
    await dialog.getByLabel("Value (₹)").fill("1200");
    return dialog;
  };
  let dialog = await addDeal("Braces");
  await dialog.getByRole("button", { name: "Add deal" }).click();
  await expect(dialog).toBeHidden({ timeout: 1000 });
  await expect(page.getByRole("region", { name: "New lead" }).getByText("Braces")).toBeVisible({ timeout: 1000 });

  // Duplicate deals are off by default: Anita already has an open deal here (still being saved), so the form says so
  // and offers only that deal, no "Add anyway".
  dialog = await addDeal("Implants package");
  await expect(dialog.getByRole("alert")).toContainText("Anita already has an open deal in this pipeline: Braces");
  await expect(dialog.getByRole("alert")).toContainText("This pipeline allows one open deal per contact");
  await expect(dialog.getByRole("button", { name: "Open that deal" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add anyway" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await db`select title from opportunities where sub_account_id = ${subAccountId}`).length, { timeout: 15_000 }).toBe(1);

  // Edit pipeline → Allow duplicate deals: now a second one can be added deliberately, and the card shows at once.
  await page.getByRole("button", { name: "Edit pipeline" }).click();
  await page.getByRole("dialog").getByLabel("Allow duplicate deals").check();
  await expect(page.getByText("Duplicate deals allowed in this pipeline.")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  dialog = await addDeal("Implants package");
  await expect(dialog.getByRole("alert")).toContainText("Add another only if it's a separate sale.");
  await dialog.getByRole("button", { name: "Add anyway" }).click();
  await expect(dialog).toBeHidden({ timeout: 1000 });
  await expect(page.getByRole("region", { name: "New lead" }).getByText("Implants package")).toBeVisible({ timeout: 1000 });
  await expect(page.getByRole("region", { name: "New lead" })).toContainText("₹2,400");
  await expect.poll(async () => (await db`select title from opportunities where sub_account_id = ${subAccountId} order by title`).map((r) => r.title), { timeout: 15_000 }).toEqual(["Braces", "Implants package"]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  await expect(page.getByRole("region", { name: "New lead" }).getByText("Braces")).toBeVisible();

  // Drag a deal: screen readers hear the deal and stage names, not ids. The drag starts on the deal title, which is a
  // link to the contact drawer: dragging still moves the card, and the drop opens no drawer.
  const card = page.locator("[data-deal-card='Braces'] [data-contact-title]");
  const a = (await card.boundingBox())!;
  const b = (await page.getByRole("region", { name: "Proposal sent" }).boundingBox())!;
  await page.mouse.move(a.x + 20, a.y + 10);
  await page.mouse.down();
  await page.mouse.move(a.x + 60, a.y + 30, { steps: 5 });
  await page.mouse.move(b.x + 60, b.y + 100, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByRole("region", { name: "Proposal sent" }).getByText("Braces")).toBeVisible();
  await expect(page.locator("[id^=DndLiveRegion]")).toHaveText("Braces moved to Proposal sent.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(async () => (await db`select s.name from opportunities o join pipeline_stages s on s.id = o.stage_id where o.sub_account_id = ${subAccountId} and o.title = 'Braces'`)[0]?.name).toBe("Proposal sent");
});
