import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

test("client portal: the student sees the invoices and documents sent to them and opens one", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PortalDocs");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Client Onboarding");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  const email = `${unique("meera")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();
  const [contact] = await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`;

  // An invoice sent to her, and a draft she shouldn't see.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  for (const sent of [true, false]) {
    await page.getByRole("button", { name: "New document" }).first().click();
    const nd = page.getByRole("dialog");
    await nd.getByLabel("Type").selectOption("invoice");
    await nd.getByLabel("Client").selectOption(contact!.id);
    await nd.getByLabel("Title").fill(sent ? "Retainer for January" : "Not sent yet");
    await nd.getByRole("button", { name: "Create draft" }).click();
    await page.waitForURL(/documents\/[0-9a-f-]{36}/);
    await page.getByLabel("Tax").selectOption({ label: "Non-GST bill" });
    if (!(await page.getByLabel("Line 1 item").count())) await page.getByRole("button", { name: "Add a line" }).click();
    await page.getByLabel("Line 1 item").fill("Retainer");
    await page.getByLabel("Line 1 unit price in rupees").fill("5000");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    if (sent) await page.getByRole("button", { name: "Mark sent and get the link" }).click();
    if (sent) await expect(page.getByRole("textbox", { name: "Link to copy" })).toHaveValue(/\/doc\//);
    await page.goto(`/s/${subAccountId}/payments/documents`);
  }

  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/account`);
  const list = student.locator("[data-portal-documents]");
  await expect(list.getByText(/Retainer for January/)).toBeVisible();
  await expect(list.getByText(/Not sent yet/)).toHaveCount(0);
  const open = list.getByRole("link", { name: /View and pay/ });
  const href = await open.getAttribute("href");
  expect(href).toMatch(/^\/doc\//);
  await student.goto(href!);
  await expect(student.getByText("Retainer for January").first()).toBeVisible();
});
