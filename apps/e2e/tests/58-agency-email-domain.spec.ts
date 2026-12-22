import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("agency email sending: add and verify a domain, use it for every client account, stop, and remove it only after confirming", async ({ page }) => {
  const { agencyId } = await newWorkspace(page, "Mailer");
  const domain = `mail.${unique("agency")}.in`;
  await page.goto(`/agency/${agencyId}/email`);
  await expect(page.getByRole("heading", { name: "Email sending" })).toBeVisible();
  await expect(page.getByText("Platform domain")).toBeVisible();
  await expect(page.getByText("No domains yet.")).toBeVisible();

  // Not a domain → a plain message; a real one shows the DNS records to add.
  await page.getByLabel("Add a domain").fill("not a domain");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("Enter a domain like yourclinic.in")).toBeVisible();
  await page.getByLabel("Add a domain").fill(domain);
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("Domain added. Now add the DNS records below.")).toBeVisible();
  await expect(page.getByLabel("Add a domain")).toHaveValue("");
  const card = page.locator("div.rounded-lg.border").filter({ hasText: domain }).filter({ has: page.getByRole("button", { name: "Remove" }) });
  await expect(card.getByText("Waiting for DNS")).toBeVisible();
  await expect(card.getByRole("columnheader", { name: "Name / host" })).toBeVisible();
  await expect(card.getByRole("columnheader", { name: "Priority" })).toBeVisible();

  // The same domain twice is refused.
  await page.getByLabel("Add a domain").fill(domain.toUpperCase());
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("That domain has already been added (here or in a client account).")).toBeVisible();

  // Verify (the SES mock reports it verified), then use it for client accounts.
  await card.getByRole("button", { name: "Verify now" }).click();
  await expect(page.getByText(`${domain} is verified. Use it for your client accounts below.`)).toBeVisible();
  await expect(card.getByText("Verified", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Use for client accounts" }).click();
  await expect(page.getByText("Client accounts now send from this domain.")).toBeVisible();
  await expect(card.getByText("Used by client accounts")).toBeVisible();
  await expect(page.getByText("Your domain", { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(`alias on ${domain.replace(/\./g, "\\.")}`))).toBeVisible();
  expect((await db`select is_default from agency_sending_domains where domain = ${domain}`)[0]!.is_default).toBe(true);

  // Stop using it: back to the platform's shared domain.
  await card.getByRole("button", { name: "Stop using for clients" }).click();
  await expect(page.getByText("Client accounts now send from the platform's shared domain.")).toBeVisible();
  await expect(page.getByText("Platform domain")).toBeVisible();
  await card.getByRole("button", { name: "Use for client accounts" }).click();
  await expect(card.getByText("Used by client accounts")).toBeVisible();

  // Removing asks first, and says what happens to the client accounts.
  let asked = "";
  page.once("dialog", (d) => ((asked = d.message()), d.dismiss()));
  await card.getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => asked).toBe(`Remove ${domain}? Your client accounts send from the platform's shared domain again.`);
  await expect(card).toBeVisible();
  expect(await db`select 1 from agency_sending_domains where domain = ${domain}`).toHaveLength(1);
  page.once("dialog", (d) => d.accept());
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Domain removed. Client accounts that used it send from the platform's shared domain again.")).toBeVisible();
  await expect(page.getByText("No domains yet.")).toBeVisible();
  expect(await db`select 1 from agency_sending_domains where domain = ${domain}`).toHaveLength(0);
});
