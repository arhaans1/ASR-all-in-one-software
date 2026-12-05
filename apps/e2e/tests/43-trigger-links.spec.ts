import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

test("trigger links: a tracked link in a broadcast is each contact's own; the click redirects, is counted and starts a workflow", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Links");
  const u = unique("tl");
  const mail = (name: string) => `${name}.${u}@gmail.com`;
  const csv = ["Name,Email,Tags", `Asha Rao,${mail("asha")},lead`, `Ravi Kumar,${mail("ravi")},lead`, ""].join("\r\n");
  await page.goto(`/s/${subAccountId}/contacts/import`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("CSV file").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: /^Import 2 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  // The link.
  await page.goto(`/s/${subAccountId}/automations/links`);
  await page.getByRole("button", { name: "New trigger link" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Book a call");
  await dialog.getByLabel("Goes to").fill("https://example.com/book?utm_source=email");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText("Created. Put {{trigger_link.book-a-call}} in an email or WhatsApp message.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("{{trigger_link.book-a-call}}")).toBeVisible();

  // A workflow: whoever clicks it gets the "hot lead" tag.
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Hot leads");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  await page.getByLabel("Trigger").selectOption({ label: "Clicked a trigger link" });
  await page.getByLabel("Link", { exact: true }).selectOption({ label: "Book a call ({{trigger_link.book-a-call}})" });
  await page.getByRole("button", { name: "Add step" }).first().click();
  await page.getByRole("menuitem", { name: "Add tag" }).click();
  await page.getByLabel("Tag", { exact: true }).fill("hot lead");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  // A broadcast with the link to both leads.
  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Call invite");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  await page.getByLabel("Subject").fill("Let's talk, {{contact.first_name}}");
  await page.getByLabel("Message").fill("Pick a time here: {{trigger_link.book-a-call}}");
  const include = page.getByLabel("Contacts with any of these tags");
  await include.fill("lead");
  await include.press("Enter");
  await expect(page.locator("p").filter({ hasText: /^2 contacts\s*Contacts without an email/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Send…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send now" }).click();

  const bodies = async () => (await sentTo("ses")).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/")).filter((b) => b.includes(u));
  const linkIn = (b: string) => /https?:[^"\s\\<>]*\/l\/[A-Za-z0-9._~-]+/.exec(b)?.[0];
  const asha = await eventually(async () => {
    await tick();
    return (await bodies()).find((b) => b.includes(mail("asha")) && linkIn(b));
  }, "Asha's email");
  const ravi = await eventually(async () => (await bodies()).find((b) => b.includes(mail("ravi")) && linkIn(b)), "Ravi's email");
  const link = linkIn(asha)!;
  expect(link).not.toBe(linkIn(ravi)); // each contact has their own
  expect(asha).not.toContain("{{trigger_link");

  // Asha clicks: sent on to the page, counted once.
  const reader = await browser.newPage();
  const go = await reader.request.get(link, { maxRedirects: 0 });
  expect(go.status()).toBeGreaterThanOrEqual(300);
  expect(go.status()).toBeLessThan(400);
  expect(go.headers()["location"]).toBe("https://example.com/book?utm_source=email");
  // A tampered link goes nowhere.
  const bad = await reader.request.get(link.slice(0, -2) + (link.endsWith("AA") ? "BB" : "AA"), { maxRedirects: 0 });
  expect(bad.status()).not.toBe(302);
  expect(bad.headers()["location"] ?? "").not.toContain("example.com");

  // The workflow tags her (and not Ravi, who didn't click).
  const [contact] = await db`select id from contacts where email = ${mail("asha")}`;
  await eventually(async () => {
    await tick();
    const [c] = await db`select tags from contacts where id = ${contact!.id}`;
    return (c!.tags as string[]).includes("hot lead");
  }, "the hot lead tag");
  const [r] = await db`select tags from contacts where email = ${mail("ravi")}`;
  expect(r!.tags).not.toContain("hot lead");

  await page.goto(`/s/${subAccountId}/automations/links`);
  const row = page.getByRole("row").filter({ hasText: "Book a call" });
  await expect(row.getByRole("cell").nth(2)).toHaveText("1");
  await expect(row.getByRole("cell").nth(3)).toHaveText("1");
});
