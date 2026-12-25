import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/DOCUMENTS.md "Styles", "Visual blocks" and "Merge fields": the look from Document settings, blocks added in the
// editor, the preview, and what the client gets, also on a phone and as a PDF.
test("an editorial proposal with visual blocks: set up in settings, written in the editor, previewed, then sent", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Editorial");
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Ishita', 'Kaul', ${`${unique("ishita")}@client.test`}) returning id`;
  const docs = `/s/${subAccountId}/payments/documents`;
  await page.goto(`${docs}/settings`);
  const look = page.locator("[data-look-settings]");
  await expect(look.getByLabel(/^Subtitle/)).toHaveValue("for {{contact.name}}");
  await look.getByRole("textbox", { name: /^Accent colour/ }).fill("red");
  await look.getByLabel(/^City/).fill("Mumbai");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText(/#D45B43/).first()).toBeVisible();
  await look.getByRole("textbox", { name: /^Accent colour/ }).fill("#D45B43");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();

  const [doc] = await db`insert into billing_documents (agency_id, sub_account_id, kind, contact_id, client, title, subtitle, gst_mode, lines)
    values (${agencyId}, ${subAccountId}, 'proposal', ${contact!.id}, ${db.json({ name: "Ishita Kaul" })}, 'CAM Funnel Proposal', 'for {{contact.name}}', 'non_gst', ${db.json([{ name: "Funnel build", qty: 1, unitPrice: 15000000, rate: 0 }])}) returning id`;
  await page.goto(`${docs}/${doc!.id}`);
  // A block goes in on its own lines, ready to type over.
  const text = page.getByLabel("Proposal text");
  await text.fill("## How it works");
  const blocks = page.getByRole("group", { name: "Add a visual block" });
  for (const b of await blocks.getByRole("button").all()) await b.click();
  await expect(text).toHaveValue(/^## How it works\n\n:::meta\n[\s\S]+\n:::\n\n:::steps\n[\s\S]+:::callout\n[\s\S]+\n:::\n$/);
  await text.fill(`${await text.inputValue()}\nHello {{contact.first_name}}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.getByRole("link", { name: "Preview" }).click();
  const preview = page.locator("[data-document]");
  await expect(preview.locator("[data-document-subtitle]")).toHaveText("for Ishita Kaul");
  await expect(preview).toContainText("Hello Ishita");
  // The draft keeps its merge fields.
  expect((await db`select body, subtitle from billing_documents where id = ${doc!.id}`)[0]).toMatchObject({ subtitle: "for {{contact.name}}", body: expect.stringContaining("{{contact.first_name}}") });

  await page.goto(`${docs}/${doc!.id}`);
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const box = page.getByRole("textbox", { name: "Link to copy" });
  await expect(box).toHaveValue(/\/doc\//);
  const link = await box.inputValue();
  const client = await browser.newPage();
  await client.goto(link);
  const view = client.locator('[data-document][data-document-style="editorial"]');
  await expect(view.getByRole("heading", { level: 1 })).toHaveText("CAM Funnel Proposal");
  await expect(view.locator("[data-document-city]")).toHaveText("Mumbai");
  await expect(view).toContainText("Hello Ishita");
  await expect(view).not.toContainText(":::");
  for (const b of ["meta", "steps", "stats", "scope", "cards", "grid", "callout"]) await expect(view.locator(`[data-document-block="${b}"]`)).toBeVisible();
  await expect(view.locator("[data-highlight]")).toHaveCSS("background-color", "rgb(20, 20, 20)");
  // Steps stand side by side, and one under the other on a phone, where nothing is wider than the screen.
  const cards = view.locator('[data-document-block="steps"] li');
  const at = async (n: number) => (await cards.nth(n).boundingBox())!;
  expect((await at(1)).y).toBeCloseTo((await at(0)).y, 0);
  await client.setViewportSize({ width: 390, height: 844 });
  expect((await at(1)).y).toBeGreaterThan((await at(0)).y + 40);
  expect(await client.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const pdf = await client.request.get(`${link}/pdf`);
  expect((await pdf.body()).toString("latin1")).toContain("Poppins-Bold");
  await client.close();

  // One document can have its own look.
  await page.reload();
  await page.locator("[data-look-fields]").getByLabel("Style").selectOption("classic");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select style from billing_documents where id = ${doc!.id}`)[0]!.style).toBe("classic");
});
