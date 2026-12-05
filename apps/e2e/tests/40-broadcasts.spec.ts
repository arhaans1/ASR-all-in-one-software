import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

test("broadcasts: an email to a tag, minus an excluded tag and Do not disturb, personalised with a custom value; the unsubscribe link works and drops them from the next one", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Bulk");
  const u = unique("bc");
  const mail = (name: string) => `${name}.${u}@gmail.com`;
  const csv = [
    "Name,Email,Phone,Tags",
    `Asha Rao,${mail("asha")},,vip`,
    `Ravi Kumar,${mail("ravi")},,"vip, staff"`,
    `Meena Pillai,${mail("meena")},,vip`,
    `Kiran Shah,${mail("kiran")},,`,
    `Phone Only,,98100 44444,vip`,
    "",
  ].join("\r\n");
  await page.goto(`/s/${subAccountId}/contacts/import`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("CSV file").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: /^Import 5 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  // Meena asked not to be emailed.
  const [meena] = await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${mail("meena")}`;
  await page.goto(`/s/${subAccountId}/contacts/${meena!.id}`);
  const dnd = page.locator("form").filter({ has: page.getByRole("checkbox", { name: "WhatsApp" }) });
  await dnd.getByRole("checkbox", { name: "Email" }).check();
  await dnd.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select dnd_channels from contacts where id = ${meena!.id}`)[0]!.dnd_channels).toEqual(["email"]);

  // An account-wide custom value for the message.
  await page.goto(`/s/${subAccountId}/custom-values`);
  await page.getByRole("button", { name: "Add value" }).first().click();
  const cv = page.getByRole("dialog");
  await cv.getByLabel("Name").fill("Clinic phone");
  await cv.getByLabel("Value").fill("080 4567 8900");
  await cv.getByRole("button", { name: "Add value" }).click();
  await expect(cv).toBeHidden();
  await expect(page.getByText("{{custom_values.clinic_phone}}")).toBeVisible();

  // A broadcast to "vip", except "staff".
  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Diwali offer");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const broadcastId = /broadcasts\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Subject").fill("Diwali offer for {{contact.first_name | friend}}");
  await page.getByLabel("Message").fill("Hi {{contact.first_name}}, 20% off whitening this week. Call {{custom_values.clinic_phone}}.");
  const include = page.getByLabel("Contacts with any of these tags");
  await include.fill("vip");
  await include.press("Enter");
  const exclude = page.getByLabel("Except contacts tagged");
  await exclude.fill("staff");
  await exclude.press("Enter");
  // Asha only: Ravi is staff, Meena is on Do not disturb, one has no email, Kiran isn't a vip.
  await expect(page.locator("p").filter({ hasText: /^1 contact\s*Contacts without an email/ })).toBeVisible();
  // Changing who gets it saves the draft (subject and message too).
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect.poll(async () => (await db`select subject from broadcasts where id = ${broadcastId}`)[0]!.subject).toBe("Diwali offer for {{contact.first_name | friend}}");
  await page.getByRole("button", { name: "Send…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send now" }).click();

  // The jobs tick sends the batch: one personalised email, to Asha.
  const sent = async () => (await sentTo("ses")).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/")).filter((b) => b.includes(u));
  const asha = await eventually(async () => {
    await tick();
    return (await sent()).find((b) => b.includes(mail("asha")));
  }, "the broadcast email");
  expect(asha).toContain("Diwali offer for Asha");
  expect(asha).toContain("Hi Asha, 20% off whitening this week. Call 080 4567 8900.");
  await expect.poll(async () => (await db`select status from broadcasts where id = ${broadcastId}`)[0]!.status, { timeout: 20_000 }).toBe("sent");
  await tick();
  expect((await sent()).filter((b) => /ravi|meena|kiran/.test(b))).toEqual([]);
  expect((await sent()).filter((b) => b.includes(mail("asha")))).toHaveLength(1);

  // Asha unsubscribes from the link in the email.
  const link = /https?:[^"\s\\<>]*\/(?:u|api\/unsubscribe)\/[A-Za-z0-9._~-]+/.exec(asha!)![0];
  const reader = await browser.newPage();
  await reader.goto(link);
  await expect(reader.getByRole("heading", { name: "Unsubscribe from emails?" })).toBeVisible();
  await reader.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(reader.getByRole("heading", { name: "You're unsubscribed" })).toBeVisible();

  // The next broadcast to the same people reaches no one.
  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("New year");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL((url) => /broadcasts\/[0-9a-f-]{36}/.test(url.pathname) && !url.pathname.endsWith(broadcastId));
  const again = page.getByLabel("Contacts with any of these tags");
  await again.fill("vip");
  await again.press("Enter");
  await page.getByLabel("Except contacts tagged").fill("staff");
  await page.getByLabel("Except contacts tagged").press("Enter");
  await expect(page.locator("p").filter({ hasText: /^0 contacts\s*Contacts without an email/ })).toBeVisible();

  // Reporting counts it all: 5 new leads (the import) and 1 message sent.
  await page.goto(`/s/${subAccountId}/reporting`);
  const tile = (label: string) => page.locator("div.rounded-xl").filter({ has: page.getByText(label, { exact: true }) }).locator("p.text-2xl");
  await expect(tile("New leads")).toHaveText("5");
  await expect(tile("Messages sent")).toHaveText("1");
  await expect(tile("Appointments booked")).toHaveText("0");
});
