import { createCipheriv, randomBytes } from "node:crypto";
import { chromium, expect, test, type Locator, type Page } from "@playwright/test";
import { OTP_CHANNEL_ID, R2_APP_URL } from "../servers/env";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// Signing in to the member portal with a code on WhatsApp (docs/COURSES.md "WhatsApp codes"), on the app instance that has
// OTP_WHATSAPP_CHANNEL_ID set (servers/start.ts): the sign-in page, a stranger's number, a number from a public form, the About
// page on a phone, and the portal's own domain. 312-portal-sign-in-codes.spec.ts checks that it's hidden while it's off.
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

/** Sealed as the app does (packages/core/src/ai.ts), with the e2e key. */
function seal(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.alloc(32, 7), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

type Otp = { to?: string; template?: { name: string; components: { type: string; parameters: { text: string }[] }[] } };
const messagesTo = async (phone: string) => (await sentTo("graph")).map((r) => r.body as Otp).filter((b) => b.template?.name === "asr_login_otp" && b.to === phone.slice(1));
const codeFor = (phone: string) => eventually(async () => (await messagesTo(phone)).at(-1)?.template?.components[0]?.parameters[0]?.text, `the WhatsApp code for ${phone}`);
/** An Indian mobile no other test uses. */
const mobile = () => `9${String(randomBytes(4).readUInt32BE(0) % 1_000_000_000).padStart(9, "0")}`;

async function askByPhone(form: Page | Locator, number: string) {
  await form.getByRole("button", { name: "WhatsApp", exact: true }).click();
  await form.getByLabel("WhatsApp number").fill(number);
  await form.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(form.getByText(/has access, a 6-digit code is on its way on WhatsApp/)).toBeVisible();
}

test("a member signs in to the portal with a WhatsApp code, on the app's address and the portal's own domain", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { subAccountId, agencyId } = await newWorkspace(page, "PortalWhatsApp");
  await db`insert into messaging_channels (id, agency_id, sub_account_id, kind, address, settings, encrypted_secret)
    values (${OTP_CHANNEL_ID}, ${agencyId}, ${subAccountId}, 'whatsapp', '+919999900000', ${db.json({ phoneNumberId: "555000111" })}, ${seal(JSON.stringify({ accessToken: "e2e-wa-token" }))})
    on conflict (id) do nothing`;
  const [course] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Yoga basics', 'published') returning id`;
  const member = async (saved: string, email: string) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, phone, email, first_name) values (${agencyId}, ${subAccountId}, ${saved}, ${email}, 'Priya') returning id`;
    await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${c!.id})`;
  };
  const [one, two, nobody, attacker] = [mobile(), mobile(), mobile(), mobile()];
  const victim = `${unique("meera")}@gmail.com`;
  // Saved without a country code and with spaces; and with one, with dashes.
  await member(`${one.slice(0, 5)} ${one.slice(5)}`, victim);
  await member(`+91-${two}`, `${unique("ravi")}@gmail.com`);

  // ── The sign-in page, opened from a share link ──
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const visitor = await ctx.newPage();
  await visitor.goto(`${R2_APP_URL}/learn/${subAccountId}?next=/c/${course!.id}`);
  await expect(visitor.getByRole("link", { name: "Continue with Google" })).toBeVisible();
  // Email stays the first choice, with everything it had.
  await expect(visitor.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Send a sign-in link" })).toBeVisible();
  await shot(visitor, "portal-wa-email");
  await visitor.getByRole("button", { name: "WhatsApp", exact: true }).click();
  await expect(visitor.getByRole("button", { name: "Email me a code" })).toBeHidden();
  await expect(visitor.getByRole("combobox", { name: "Country" })).toHaveValue("IN");
  await shot(visitor, "portal-wa-ask");
  expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await askByPhone(visitor, `0${one}`);
  await expect(visitor.getByText(`+91${one}`)).toBeVisible();
  const code = await codeFor(`+91${one}`);
  await shot(visitor, "portal-wa-code");
  // A look at Email and back keeps the step.
  await visitor.getByRole("button", { name: "Email", exact: true }).click();
  await expect(visitor.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await visitor.getByRole("button", { name: "WhatsApp", exact: true }).click();
  await visitor.getByLabel("6-digit code").fill(code === "000000" ? "000001" : "000000");
  await expect(visitor.getByText("That code isn't right. 4 tries left.")).toBeVisible();
  await visitor.getByLabel("6-digit code").fill(code);
  await visitor.waitForURL(new RegExp(`/learn/${subAccountId}/c/${course!.id}`));
  await expect(visitor.getByText("Yoga basics").filter({ visible: true }).first()).toBeVisible();
  await ctx.close();

  // ── A stranger, and someone who put their own number on a member through a public form: the same words, no message ──
  await db`select app.upsert_public_contact(${agencyId}, ${subAccountId}, ${db.json({ email: victim, phone: `+91${attacker}` })}, '{}', 'Form', false)`;
  for (const number of [nobody, attacker]) {
    const p = await browser.newPage();
    await p.goto(`${R2_APP_URL}/learn/${subAccountId}`);
    await askByPhone(p, number);
    await p.getByLabel("6-digit code").fill("123456");
    await expect(p.getByText("That code isn't right. 4 tries left.")).toBeVisible();
    expect(await messagesTo(`+91${number}`)).toEqual([]);
    await p.close();
  }

  // ── The About page's sign-in box, on the portal's own domain ──
  await db`insert into portal_settings (agency_id, sub_account_id, portal_id, about_page) values (${agencyId}, ${subAccountId}, ${subAccountId}, true) on conflict (portal_id) do update set about_page = true`;
  const host = `${unique("learn")}.e2e-portal.test`;
  await db`insert into domains (agency_id, sub_account_id, hostname, status, purpose) values (${agencyId}, ${subAccountId}, ${host}, 'active', 'portal')`;
  const own = await chromium.launch({ args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`, "--no-proxy-server"], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) });
  try {
    const onDomain = await own.newPage();
    await onDomain.goto(`http://${host}:${new URL(R2_APP_URL).port}/`);
    const box = onDomain.locator("#about-sign-in");
    await askByPhone(box, two);
    await shot(onDomain, "portal-wa-about");
    await box.getByLabel("6-digit code").fill(await codeFor(`+91${two}`));
    await expect(onDomain.getByRole("button", { name: "Account menu" })).toBeVisible();
    expect(new URL(onDomain.url())).toMatchObject({ hostname: host, pathname: "/" });
  } finally {
    await own.close();
  }
});
