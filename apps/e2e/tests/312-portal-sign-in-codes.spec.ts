import { chromium, expect, test, type Page } from "@playwright/test";
import { APP_URL } from "../servers/env";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// Signing in to the member portal with a 6-digit code (docs/COURSES.md "Signing in"): on the sign-in page (Google first,
// then the code, the sign-in link below), on the About page's sign-in box, and on the portal's own domain.
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

/** The code in the newest email to `email` after `before` sends. */
const codeFor = (email: string, before: number) =>
  eventually(async () => {
    const mail = (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body)).filter((m) => m.includes(email)).at(-1);
    return mail && /sign-in code: (\d{6})/.exec(mail)?.[1];
  }, `the code for ${email}`);

test("a member signs in to the portal with a code: sign-in page, About page and the portal's own domain", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { subAccountId, agencyId } = await newWorkspace(page, "PortalCode");
  const email = `${unique("priya")}@gmail.com`;
  const other = `${unique("ravi")}@gmail.com`;
  const third = `${unique("meera")}@gmail.com`;
  const [course] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Yoga basics', 'published') returning id`;
  for (const e of [email, other, third]) {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subAccountId}, ${e}, 'Priya') returning id`;
    await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${c!.id})`;
  }

  // ── The sign-in page, opened from a share link ──
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const member = await ctx.newPage();
  await member.goto(`/learn/${subAccountId}?next=/c/${course!.id}`);
  const google = member.getByRole("link", { name: "Continue with Google" });
  const ask = member.getByRole("button", { name: "Email me a code" });
  const link = member.getByRole("button", { name: "Send a sign-in link" });
  const top = async (l: typeof ask) => (await l.boundingBox())!.y;
  expect(await top(google)).toBeLessThan(await top(ask));
  expect(await top(ask)).toBeLessThan(await top(link));
  // WhatsApp codes stay hidden until OTP_WHATSAPP_CHANNEL_ID is set, which this run doesn't.
  await expect(member.getByRole("button", { name: "WhatsApp" })).toHaveCount(0);
  await shot(member, "portal-ask");
  // The sign-in link is still there, one tap away, and keeps the email typed.
  await member.getByLabel("Email").fill(email);
  await link.click();
  await expect(member.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expect(member.getByLabel("Email")).toHaveValue(email);
  await shot(member, "portal-link");
  await member.getByRole("button", { name: "Use a 6-digit code instead" }).click();
  const before = (await sentTo("ses")).length;
  await ask.click();
  await expect(member.getByText(/has access, a 6-digit code is on its way/)).toBeVisible();
  await expect(member.getByRole("button", { name: /^Resend in \d+s$/ })).toBeDisabled();
  await shot(member, "portal-code");
  const code = await codeFor(email, before);
  await member.getByLabel("6-digit code").fill(code === "000000" ? "000001" : "000000");
  await expect(member.getByText("That code isn't right. 4 tries left.")).toBeVisible();
  // The sixth digit sends it; they land on the shared course, signed in.
  await member.getByLabel("6-digit code").fill(code);
  await member.waitForURL(new RegExp(`/learn/${subAccountId}/c/${course!.id}`));
  await expect(member.getByText("Yoga basics").filter({ visible: true }).first()).toBeVisible();
  const [kept] = await db<{ subject: string; body: string }[]>`select m.subject, m.body from messages m join conversations v on v.id = m.conversation_id join contacts c on c.id = v.contact_id where c.email = ${email}`;
  expect(`${kept!.subject} ${kept!.body}`).not.toContain(code);
  await ctx.close();

  // ── Someone who isn't a member sees the same words, and gets no email ──
  const strangerPage = await browser.newPage();
  const nobody = `${unique("nobody")}@gmail.com`;
  await strangerPage.goto(`/learn/${subAccountId}`);
  await strangerPage.getByLabel("Email").fill(nobody);
  await strangerPage.getByRole("button", { name: "Email me a code" }).click();
  await expect(strangerPage.getByText(/has access, a 6-digit code is on its way/)).toBeVisible();
  await strangerPage.getByLabel("6-digit code").fill("123456");
  await expect(strangerPage.getByText("That code isn't right. 4 tries left.")).toBeVisible();
  expect(JSON.stringify((await sentTo("ses")).map((r) => r.body))).not.toContain(nobody);
  await strangerPage.close();

  // ── The About page's sign-in box ──
  await db`insert into portal_settings (agency_id, sub_account_id, portal_id, about_page) values (${agencyId}, ${subAccountId}, ${subAccountId}, true) on conflict (portal_id) do update set about_page = true`;
  const about = await browser.newPage();
  await about.goto(`/learn/${subAccountId}`);
  const box = about.getByTestId("portal-about").locator("#about-sign-in");
  await expect(box.getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await shot(about, "portal-about");
  const sent = (await sentTo("ses")).length;
  await box.getByLabel("Email").fill(other);
  await box.getByRole("button", { name: "Email me a code" }).click();
  await box.getByLabel("6-digit code").fill(await codeFor(other, sent));
  await expect(about.getByRole("button", { name: "Account menu" })).toBeVisible();
  await about.close();

  // ── The portal's own domain: a browser that finds it at the test server, so Host and Origin are the domain's own ──
  const host = `${unique("learn")}.e2e-portal.test`;
  await db`insert into domains (agency_id, sub_account_id, hostname, status, purpose) values (${agencyId}, ${subAccountId}, ${host}, 'active', 'portal')`;
  const own = await chromium.launch({ args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`, "--no-proxy-server"], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) });
  try {
    const onDomain = await own.newPage();
    await onDomain.goto(`http://${host}:${new URL(APP_URL).port}/`);
    const mails = (await sentTo("ses")).length;
    const form = onDomain.locator("#about-sign-in");
    await form.getByLabel("Email").fill(third);
    await form.getByRole("button", { name: "Email me a code" }).click();
    await form.getByLabel("6-digit code").fill(await codeFor(third, mails));
    await expect(onDomain.getByRole("button", { name: "Account menu" })).toBeVisible();
    expect(new URL(onDomain.url())).toMatchObject({ hostname: host, pathname: "/" });
    // The session is the whole domain's.
    await onDomain.goto(`http://${host}:${new URL(APP_URL).port}/learning`);
    await expect(onDomain.getByRole("link", { name: /Yoga basics/ }).first()).toBeVisible();
  } finally {
    await own.close();
  }
});
