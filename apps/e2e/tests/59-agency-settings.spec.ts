import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("agency settings: name and colour, client onboarding details, logo checks, mailbox checker key, and a custom app domain removed only after confirming", async ({ page }) => {
  const { agencyId } = await newWorkspace(page, "Brand");
  await page.goto(`/agency/${agencyId}/settings`);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

  // Name and colour: a colour too light for white text is refused; a dark one is saved.
  const brand = page.locator("form").filter({ has: page.getByLabel("Agency name") });
  await brand.getByLabel("Agency name").fill("Bright Lane Media");
  await brand.getByLabel("Brand colour hex code").fill("#fefefe");
  await brand.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("That colour is too light for white button text. Pick a darker shade.")).toBeVisible();
  await brand.getByLabel("Brand colour hex code").fill("#1E40AF");
  await brand.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  await expect.poll(async () => (await db`select name, branding->>'primaryColor' as color from agencies where id = ${agencyId}`)[0]).toMatchObject({ name: "Bright Lane Media", color: "#1e40af" });
  await page.reload();
  await expect(page.getByText("Bright Lane Media", { exact: true }).first()).toBeVisible();

  // Client onboarding: a Meta Business ID is a number; the video needs a full https link.
  const onboarding = page.locator("form").filter({ has: page.getByLabel("Meta Business ID") });
  await onboarding.getByLabel("Meta Business ID").fill("BM-510878");
  await onboarding.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("A Meta Business ID is a number, e.g. 510878439923195")).toBeVisible();
  await onboarding.getByLabel("Meta Business ID").fill("510878439923195");
  await onboarding.getByLabel("Welcome video").fill("https://www.loom.com/share/abc123");
  await onboarding.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select branding->>'metaBusinessId' as meta, branding->>'welcomeVideoUrl' as video from agencies where id = ${agencyId}`)[0]).toMatchObject({ meta: "510878439923195", video: "https://www.loom.com/share/abc123" });

  // Logo: only real PNG, JPG or WebP images.
  const logo = page.locator("form").filter({ has: page.getByLabel("Logo file") });
  // The wrong type is refused in the browser, before anything is uploaded (the server checks again).
  await logo.getByLabel("Logo file").setInputFiles({ name: "logo.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(logo.getByText("That type of file isn't accepted here.")).toBeVisible();
  await logo.getByLabel("Logo file").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("not really a png") });
  await logo.getByRole("button", { name: "Upload" }).click();
  await expect(page.getByText("That file doesn't look like a valid image.")).toBeVisible();

  // Mailbox checker: can't switch on without a key; a key is stored encrypted and shown by its last characters.
  const checker = page.locator("form").filter({ has: page.getByLabel("API key") });
  await checker.getByLabel("Check mailboxes when forms are submitted").check();
  await checker.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/add the API key first/i)).toBeVisible();
  await checker.getByLabel("API key").fill("short");
  await checker.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Paste the full API key.")).toBeVisible();
  await checker.getByLabel("Service").selectOption("neverbounce");
  await checker.getByLabel("API key").fill("nb-e2e-secret-98761234");
  await checker.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select 1 from agency_mailbox_checkers where agency_id = ${agencyId}`).length).toBe(1);
  const [mc] = await db`select provider, enabled, key_hint, encrypted_key from agency_mailbox_checkers where agency_id = ${agencyId}`;
  expect(mc).toMatchObject({ provider: "neverbounce", enabled: true, key_hint: "1234" });
  expect(mc!.encrypted_key).not.toContain("98761234");
  await page.reload();
  await expect(checker.getByLabel("API key")).toHaveAttribute("placeholder", "Saved, ending 1234");
  await expect(checker.getByLabel("Service")).toHaveValue("neverbounce");
  // Switching it off keeps the key.
  await checker.getByLabel("Check mailboxes when forms are submitted").uncheck();
  await checker.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select enabled, key_hint from agency_mailbox_checkers where agency_id = ${agencyId}`)[0]).toMatchObject({ enabled: false, key_hint: "1234" });

  // Phone verification (Twilio Lookup): the same, with an Account SID and an Auth Token, and which numbers to block.
  const phone = page.locator("form").filter({ has: page.getByLabel("Twilio Account SID") });
  await expect(phone.getByLabel("Block virtual / burner VoIP numbers")).toBeChecked();
  await expect(phone.getByLabel("Block fixed VoIP numbers")).not.toBeChecked();
  await expect(phone.getByLabel("Block landlines")).not.toBeChecked();
  await expect(page.getByLabel("Test a number")).toHaveCount(0);
  await phone.getByLabel("Check phone numbers when forms are submitted").check();
  await phone.getByRole("button", { name: "Save" }).click();
  await expect(phone.getByText("Add the Account SID and Auth Token first.")).toBeVisible();
  await phone.getByLabel("Twilio Account SID").fill(`AC${"0123456789abcdef".repeat(2)}`);
  await phone.getByLabel("Twilio Auth Token").fill("e2e-twilio-token-secret-5678");
  await phone.getByLabel("Block landlines").check();
  await phone.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select 1 from agency_phone_checkers where agency_id = ${agencyId}`).length).toBe(1);
  const [pc] = await db`select * from agency_phone_checkers where agency_id = ${agencyId}`;
  expect(pc).toMatchObject({ provider: "twilio", enabled: true, sid_hint: "cdef", token_hint: "5678", block_non_fixed_voip: true, block_fixed_voip: false, block_landline: true });
  expect(`${pc!.encrypted_sid}${pc!.encrypted_token}`).not.toMatch(/0123456789abcdef/);
  await page.reload();
  await expect(phone.getByLabel("Twilio Account SID")).toHaveAttribute("placeholder", "Saved, ending cdef");
  await expect(phone.getByLabel("Twilio Auth Token")).toHaveAttribute("placeholder", "Saved, ending 5678");
  // A number the free check refuses is answered without asking Twilio.
  await page.getByLabel("Test a number").fill("99999 99999");
  await page.getByRole("button", { name: "Test number" }).click();
  await expect(page.getByText(/Twilio wasn't asked/)).toBeVisible();

  // Custom app domain: connect shows the DNS record; removing asks first.
  const host = `app.${unique("brand")}.in`;
  const domainForm = page.locator("form").filter({ has: page.getByLabel("Domain", { exact: true }) });
  await domainForm.getByLabel("Domain", { exact: true }).fill(host);
  await domainForm.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText(`${host} saved. Now add the DNS record shown.`)).toBeVisible();
  await expect(page.getByText("Waiting for DNS")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Value" })).toBeVisible();
  let asked = "";
  page.once("dialog", (d) => ((asked = d.message()), d.dismiss()));
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => asked).toContain(`Remove ${host}?`);
  expect((await db`select branding->>'appDomain' as d from agencies where id = ${agencyId}`)[0]!.d).toBe(host);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("App domain removed.")).toBeVisible();
  await expect(page.getByText("Waiting for DNS")).toHaveCount(0);
  expect((await db`select branding->>'appDomain' as d from agencies where id = ${agencyId}`)[0]!.d).toBeNull();
});
