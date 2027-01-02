import { createCipheriv, randomBytes } from "node:crypto";
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { APP_URL, OTP_CHANNEL_ID, R2_APP_URL } from "../servers/env";
import { createClientAccount, db, eventually, mock, newWorkspace, sentTo, signUp, unique } from "./helpers";

// An agency's own WhatsApp number for sign-in codes (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes"): connected
// in Agency settings, its template submitted and approved, a test code, then codes in its client accounts' portals and on its own
// app domain go from it. The main app has no platform number here, so another agency's portal offers no WhatsApp; the app that has
// one (R2_APP_URL) falls back to it. Meta is mocked (servers/mocks.ts).
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

function seal(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.alloc(32, 7), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
const digits = (n: number) => String(randomBytes(6).readUIntBE(0, 6)).padStart(n, "1").slice(-n);
const mobile = () => `9${digits(9)}`;

type Otp = { to?: string; template?: { name: string; components: { parameters: { text: string }[] }[] } };
const sends = async (phone: string) => (await sentTo("graph")).filter((r) => r.path.includes("/messages") && (r.body as Otp).to === `91${phone}`).map((r) => ({ from: /\/(\d+)\/messages/.exec(r.path)?.[1], template: (r.body as Otp).template!.name, code: (r.body as Otp).template!.components[0]!.parameters[0]!.text }));
const firstSend = (phone: string) => eventually(async () => (await sends(phone)).at(-1), `the WhatsApp code for ${phone}`);

async function addMember(agencyId: string, subAccountId: string) {
  const phone = mobile();
  const [course] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Yoga basics', 'published') returning id`;
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, phone, email, first_name) values (${agencyId}, ${subAccountId}, ${`+91${phone}`}, ${`${unique("m")}@gmail.com`}, 'Priya') returning id`;
  await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${c!.id})`;
  return phone;
}

async function askInPortal(browser: Browser, origin: string, subAccountId: string, phone: string) {
  const p = await (await browser.newContext()).newPage();
  await p.goto(`${origin}/learn/${subAccountId}`);
  await p.getByRole("button", { name: "WhatsApp", exact: true }).click();
  await p.getByLabel("WhatsApp number").fill(phone);
  await p.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(p.getByText(/has access, a 6-digit code is on its way on WhatsApp/)).toBeVisible();
  return p;
}

test("an agency connects its own WhatsApp number for codes: template, test, its portals and its own sign-in page; others keep the platform's", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { agencyId, subAccountId, email } = await newWorkspace(page, "AgencyOtp");
  await db`update agencies set plan = 'unlimited' where id = ${agencyId}`;
  const second = await createClientAccount(page, agencyId, unique("Second client"));
  const waba = digits(12);
  const token = `e2e-agency-wa-token-${randomBytes(6).toString("hex")}`;

  // The platform's number, for the app that has it on (the same row 342-portal-whatsapp-codes.spec.ts uses).
  const other = await (await browser.newContext()).newPage();
  const b = await newWorkspace(other, "OtherOtp");
  await db`insert into messaging_channels (id, agency_id, sub_account_id, kind, address, settings, encrypted_secret)
    values (${OTP_CHANNEL_ID}, ${b.agencyId}, ${b.subAccountId}, 'whatsapp', '+919999900000', ${db.json({ phoneNumberId: "555000111" })}, ${seal(JSON.stringify({ accessToken: "e2e-wa-token" }))})
    on conflict (id) do nothing`;

  // ── Connect ──
  await page.goto(`/agency/${agencyId}/settings`);
  const card = page.getByTestId("whatsapp-otp");
  await expect(card.getByText("WhatsApp sign-in is off for the platform")).toBeVisible();
  const manual = card.locator("details").filter({ hasText: "Connect with your own Meta app" });
  if (!(await manual.getByLabel("Access token").isVisible())) await manual.locator("summary").click();
  await manual.getByLabel("WhatsApp Business Account ID").fill(waba);
  await manual.getByLabel("Phone number ID").fill("99999999");
  await manual.getByLabel("Access token").fill(token);
  await manual.getByRole("button", { name: "Connect number" }).click();
  await expect(card.getByText("isn't on this WhatsApp Business Account")).toBeVisible();
  await manual.getByLabel("WhatsApp Business Account ID").fill(waba);
  await manual.getByLabel("Phone number ID").fill(`${waba}1`);
  await manual.getByLabel("Access token").fill(token);
  await manual.getByRole("button", { name: "Connect number" }).click();
  await expect(card.getByTestId("otp-connection")).toHaveText("Connected");
  await expect(card.getByText("+91 90000 12345")).toBeVisible();
  await expect(card.getByTestId("otp-template")).toHaveText("Not submitted");
  await expect(card.getByRole("button", { name: "Send test OTP" })).toBeDisabled();
  await shot(page, "otp-connected");

  // ── The template: offered right after connecting, then Meta's review ──
  await card.getByRole("button", { name: "Submit template to Meta" }).click();
  await expect(card.getByTestId("otp-template")).toContainText("Pending review");
  const [submitted] = await mock<{ name: string; category: string; language: string }[]>("/__mock/wa-template", { waba, status: "PENDING" });
  expect(submitted).toMatchObject({ name: "login_code_otp", category: "AUTHENTICATION", language: "en_US" });

  // Until it's approved the platform's number sends (where there is one), and nothing here.
  const early = await addMember(agencyId, subAccountId);
  await askInPortal(browser, R2_APP_URL, subAccountId, early);
  expect(await firstSend(early)).toMatchObject({ from: "555000111", template: "asr_login_otp" });

  await mock("/__mock/wa-template", { waba, status: "APPROVED" });
  await card.getByRole("button", { name: "Refresh status" }).click();
  await expect(card.getByTestId("otp-template")).toContainText("Approved");
  await expect(card.getByText("Your number", { exact: true })).toBeVisible();

  // ── A test code ──
  const mine = mobile();
  await card.getByLabel("Send a test code").fill(mine);
  await card.getByRole("button", { name: "Send test OTP" }).click();
  await expect(card.getByTestId("otp-test-sent")).toContainText(`+91${mine}`);
  expect(await firstSend(mine)).toMatchObject({ from: `${waba}1`, template: "login_code_otp" });
  await shot(page, "otp-ready");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 720 });

  // The token never comes back to the browser, and is stored encrypted.
  await page.reload();
  expect(await page.content()).not.toContain(token);
  expect((await db`select encrypted_secret as s from agency_otp_senders where agency_id = ${agencyId}`)[0]!.s).toMatch(/^v1\./);

  // ── Portals: every client account of this agency, and no other agency's ──
  for (const [origin, sub] of [[APP_URL, subAccountId], [APP_URL, second], [R2_APP_URL, second]] as const) {
    const phone = await addMember(agencyId, sub);
    const visitor = await askInPortal(browser, origin, sub, phone);
    const sent = await firstSend(phone);
    expect(sent).toMatchObject({ from: `${waba}1`, template: "login_code_otp" });
    await visitor.getByLabel("6-digit code").fill(sent.code);
    await expect(visitor.getByRole("button", { name: "Account menu" })).toBeVisible();
    await visitor.context().close();
  }
  await other.goto(`${APP_URL}/learn/${b.subAccountId}`);
  await other.context().clearCookies();
  await other.goto(`${APP_URL}/learn/${b.subAccountId}`);
  await expect(other.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await expect(other.getByRole("button", { name: "WhatsApp", exact: true })).toHaveCount(0);
  const theirs = await addMember(b.agencyId, b.subAccountId);
  await askInPortal(browser, R2_APP_URL, b.subAccountId, theirs);
  expect(await firstSend(theirs)).toMatchObject({ from: "555000111", template: "asr_login_otp" });

  // ── The agency's own app domain: its people sign in with its number; on the main address WhatsApp stays off ──
  const host = `${unique("crm")}.e2e-agency.test`;
  await db`update agencies set branding = branding || ${db.json({ appDomain: host, appDomainStatus: "active" })} where id = ${agencyId}`;
  const phone = mobile();
  await db`insert into login_phones (user_id, phone) select id, ${`+91${phone}`} from profiles where lower(email) = ${email.toLowerCase()} on conflict (user_id) do update set phone = excluded.phone`;
  const own = await chromium.launch({ args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`, "--no-proxy-server"], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) });
  try {
    const login = await own.newPage();
    await login.goto(`http://${host}:${new URL(APP_URL).port}/login`);
    await login.getByRole("link", { name: "WhatsApp", exact: true }).click();
    await login.getByLabel("WhatsApp number").fill(phone);
    await login.getByRole("button", { name: "Send code on WhatsApp" }).click();
    const sent = await firstSend(phone);
    expect(sent).toMatchObject({ from: `${waba}1`, template: "login_code_otp" });
    await shot(login, "otp-login");
    await login.getByLabel("6-digit code").fill(sent.code);
    await login.waitForURL(new RegExp(`/agency/${agencyId}`));
  } finally {
    await own.close();
  }
  const main = await (await browser.newContext()).newPage();
  await main.goto("/login");
  await expect(main.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await expect(main.getByRole("link", { name: "WhatsApp", exact: true })).toHaveCount(0);

  // ── Disconnect: back to the platform default ──
  page.once("dialog", (d) => void d.accept());
  await card.getByRole("button", { name: "Disconnect and use the platform default" }).click();
  await expect(card.getByText("WhatsApp sign-in is off for the platform")).toBeVisible();
  expect(await db`select 1 from agency_otp_senders where agency_id = ${agencyId}`).toHaveLength(0);
  const last = await addMember(agencyId, second);
  await askInPortal(browser, R2_APP_URL, second, last);
  expect(await firstSend(last)).toMatchObject({ from: "555000111" });
});

test("an agency admin opens Agency settings for the WhatsApp OTP and AI answer check cards, not the owners' ones; other agency staff can't", async ({ page, browser }) => {
  const { agencyId } = await newWorkspace(page, "OtpAdmin");
  const person = async (role: string) => {
    const p = await (await browser.newContext()).newPage();
    const email = `${unique(role)}@e2e.test`;
    await signUp(p, "Asha", email);
    const [u] = await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
    await db`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${u!.id}, 'staff')`;
    await db`update memberships set role_id = (select id from roles where key = ${role} and agency_id is null) where user_id = ${u!.id} and agency_id = ${agencyId} and sub_account_id is null`;
    return p;
  };
  const admin = await person("agency_admin");
  await admin.goto(`/agency/${agencyId}/settings`);
  await expect(admin.getByTestId("whatsapp-otp")).toBeVisible();
  await expect(admin.getByLabel("Access token")).toBeVisible();
  await expect(admin.locator("#ai-lead-check")).toBeVisible();
  await expect(admin.locator("#menu-links")).toHaveCount(0);
  await expect(admin.getByRole("link", { name: "Agency settings" }).first()).toBeAttached();
  await shot(admin, "otp-admin");
  const staff = await person("agency_staff");
  await staff.goto(`/agency/${agencyId}/settings`);
  await expect(staff.getByTestId("whatsapp-otp")).toHaveCount(0);
  await expect(staff).toHaveURL(/no-access/);
});
