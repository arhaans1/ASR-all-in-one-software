import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("Client account settings: name and time zone (unknown zones refused), GST details with clear errors, invoice numbering", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Settings");
  await page.goto(`/s/${subAccountId}/profile`);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  const account = page.locator("form").filter({ has: page.getByLabel("Time zone") });

  // An unknown time zone is refused with a hint; a real one saves with the new name.
  await account.getByLabel("Name", { exact: true }).fill("Glow Dental");
  await account.getByLabel("Time zone").fill("Mars/Base");
  await account.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Unknown time zone (use a name like Asia/Kolkata).")).toBeVisible();
  await account.getByLabel("Time zone").fill("Asia/Dubai");
  await account.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select name, timezone from sub_accounts where id = ${subAccountId}`)[0]).toEqual({ name: "Glow Dental", timezone: "Asia/Dubai" });

  // GST (its own Settings tab): invoices are off until a GSTIN, legal name and address are saved.
  const gst = page.locator("form").filter({ has: page.getByLabel("GSTIN") });
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "GST" }).click();
  await page.waitForURL(/\/profile\?tab=gst$/);
  await expect(page.getByText("Invoices off")).toBeVisible();
  await expect(gst.getByText(/next: GLO\/\d{4}-\d{2}\/0001/)).toBeVisible();
  // A wrong check digit.
  await gst.getByLabel("GSTIN").fill("29ABCDE1234F1ZX");
  await gst.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("That GSTIN doesn't look right")).toBeVisible();
  // A real GSTIN (lowercase and spaces are fine) but no legal name.
  await gst.getByLabel("GSTIN").fill("29abcde 1234f1zw");
  await gst.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Enter the legal name on your GST registration")).toBeVisible();
  await gst.getByLabel("Legal name").fill("Glow Dental Private Limited");
  await gst.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Enter your registered address")).toBeVisible();
  await gst.getByLabel("Registered address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await gst.getByLabel("Invoice prefix").fill("gd1");
  await gst.getByLabel("GST rate (%)").fill("12");
  await gst.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select gstin, invoice_prefix, gst_rate from tax_profiles where sub_account_id = ${subAccountId}`)[0]).toEqual({
    gstin: "29ABCDE1234F1ZW",
    invoice_prefix: "GD1",
    gst_rate: 12,
  });
  await page.reload();
  await expect(page.getByText("Invoices on")).toBeVisible();
  await expect(gst.getByText("Karnataka", { exact: true })).toBeVisible();
  await expect(gst.getByText(/next: GD1\/\d{4}-\d{2}\/0001/)).toBeVisible();

  // A bad HSN/SAC code says what's expected.
  await gst.getByLabel("HSN/SAC").evaluate((el: HTMLInputElement) => el.removeAttribute("pattern"));
  await gst.getByLabel("HSN/SAC").fill("12");
  await gst.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("HSN/SAC is 4 to 8 digits")).toBeVisible();

  // Clearing the GSTIN turns invoices off again.
  await page.reload();
  await gst.getByLabel("GSTIN").fill("");
  await gst.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select gstin from tax_profiles where sub_account_id = ${subAccountId}`)[0]!.gstin).toBeNull();
  await page.reload();
  await expect(page.getByText("Invoices off")).toBeVisible();
});
