import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("webinar: open registration, a visitor saves a seat (tagged contact, room link), registering again doesn't duplicate", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Webinar");

  await page.goto(`/s/${subAccountId}/webinars`);
  await page.getByRole("button", { name: "New webinar" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Smile Masterclass");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/webinars\/[0-9a-f-]{36}/);
  const webinarId = /webinars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Registration", { exact: true }).selectOption("published");
  await page.getByLabel(/^Video link/).fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByLabel(/^Tag registrants/).fill("masterclass");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(async () => (await db`select status from webinars where id = ${webinarId}`)[0]!.status).toBe("published");

  // A visitor registers for the first session offered.
  const email = `${unique("viewer")}@gmail.com`;
  const register = async (name: string, phone: string) => {
    const v = await browser.newPage();
    await v.goto(`/w/${webinarId}`);
    await expect(v.getByRole("heading", { name: "Smile Masterclass" })).toBeVisible();
    const first = v.getByRole("radio").first();
    if (!(await first.isChecked())) await first.check();
    await v.getByLabel("Your name").fill(name);
    await v.getByLabel("Email").fill(email);
    await expect(v.locator(".asr-dial")).toHaveText("🇮🇳 +91");
    await v.getByLabel("WhatsApp number").fill(phone);
    await v.getByRole("button", { name: /Save my seat|Watch now/ }).click();
    await v.waitForURL(/\/w\/room\//);
    return v;
  };
  const v1 = await register("Deepa Menon", "98450 88888");
  await expect(v1.getByText(/Smile Masterclass/).first()).toBeVisible();

  const [contact] = await db`select id, first_name, last_name, phone, tags from contacts where sub_account_id = ${subAccountId} and email = ${email}`;
  expect(contact).toMatchObject({ first_name: "Deepa", last_name: "Menon", phone: "+919845088888" });
  expect(contact!.tags).toContain("masterclass");
  const regs = await db`select session_at from webinar_registrations where webinar_id = ${webinarId} and contact_id = ${contact!.id}`;
  expect(regs).toHaveLength(1);

  // The same person registers again for the same time: still one contact and one seat.
  await register("Deepa Menon", "98450 88888");
  expect((await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0]!.n).toBe(1);
  expect((await db`select count(*)::int n from webinar_registrations where webinar_id = ${webinarId} and contact_id = ${contact!.id}`)[0]!.n).toBe(1);

  // Staff see one registration.
  await page.goto(`/s/${subAccountId}/webinars`);
  await expect(page.getByRole("row").filter({ hasText: "Smile Masterclass" }).getByRole("cell").nth(2)).toHaveText("1");
});
