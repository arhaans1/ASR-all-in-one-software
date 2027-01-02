import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// docs/FORMS.md "AI answer check": after submit the AI (a stand-in here) reads the answers; only real, qualified leads
// reach the booking page. The others fix their answers on the spot, or the team approves them.
const MOBILE = { width: 390, height: 844 };
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("AI answer check: review, fix, pass to the booking page, the gate, and Approve anyway", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiCheck");
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("Claude (Anthropic) API key").fill(`sk-ant-e2e-${"k".repeat(24)}WXYZ`);
  await page.getByRole("button", { name: "Save Claude (Anthropic) key" }).click();
  await expect(page.getByText("Claude (Anthropic) key saved.")).toBeVisible();

  const [cal] = await db`insert into calendars (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Strategy call') returning id`;
  const calendarId = cal!.id as string;
  const origin = new URL(page.url()).origin;
  const field = (id: string, kind: string, label: string, required = true) => ({ id, kind, label, placeholder: null, required, options: [], customFieldKey: null, param: null, showIf: null });
  const fields = [field("name", "first_name", "First name"), field("email", "email", "Email"), field("biz", "textarea", "What does your business do?")];
  const [f] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings, status)
    values (${agencyId}, ${subAccountId}, 'Application', ${db.json(fields)}, ${db.json({ validateLeads: false, redirectUrl: `${origin}/book/${calendarId}` })}, 'active') returning id`;
  const formId = f!.id as string;

  // The owner turns it on and says who is qualified.
  await page.goto(`/s/${subAccountId}/forms/${formId}`);
  await page.getByLabel("AI answer check").check();
  await page.getByLabel("What counts as a qualified lead").fill("Coaches who already have paying clients.");
  await expect(page.locator("[data-ai-key-missing]")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect.poll(async () => (await db`select settings->'aiCheck' as ai from forms where id = ${formId}`)[0]!.ai).toEqual({ enabled: true, instructions: "Coaches who already have paying clients." });

  // The booking page on its own is closed.
  const ctx = await browser.newContext({ viewport: MOBILE });
  const visitor = await ctx.newPage();
  await visitor.goto(`/book/${calendarId}`);
  await expect(visitor.getByText("Please fill in our application form first")).toBeVisible();
  expect(await noSideScroll(visitor)).toBe(true);
  expect((await visitor.request.get(`/api/book/${calendarId}/slots`)).status()).toBe(403);
  expect((await visitor.request.post(`/api/book/${calendarId}`, { data: { startsAt: new Date(Date.now() + 86_400_000).toISOString(), name: "Sneaky", email: "sneaky@gmail.com" } })).status()).toBe(403);

  // Gibberish: the wait, then a polite reason on that question alone.
  const email = `${unique("lead")}@gmail.com`;
  await visitor.goto(`/f/${formId}`);
  await visitor.getByLabel("First name").fill("Neha");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("What does your business do?").fill("asdf");
  await visitor.locator(".asr-submit").click();
  await expect(visitor.getByText("Your application is being reviewed…")).toBeVisible();
  await expect(visitor.getByText("Please describe your business properly.")).toBeVisible();
  await expect(visitor.getByLabel("Email")).toHaveCount(0);
  expect(await noSideScroll(visitor)).toBe(true);
  const one = async () => (await db`select id, contact_id, ai_check, ai_attempts from form_submissions where form_id = ${formId} and contact_id = (select id from contacts where sub_account_id = ${subAccountId} and email = ${email})`);
  expect(await one()).toMatchObject([{ ai_check: "rejected", ai_attempts: 0 }]);
  const asked = (await sentTo("anthropic")).filter((r) => JSON.stringify(r.body).includes("Coaches who already have paying clients."));
  expect((asked.at(-1)!.body as { model: string }).model).toBe("claude-haiku-5-5");

  // Fixed on the spot: on to the booking page, which opens, and books.
  await visitor.getByLabel("What does your business do?").fill("I coach dentists and have twelve paying clients");
  await visitor.getByRole("button", { name: "Send again" }).click();
  await visitor.waitForURL(/\/book\//);
  await expect(visitor.locator("[data-booking-gate]")).toHaveCount(0);
  await expect(visitor.getByRole("heading", { name: "Strategy call" })).toBeVisible();
  const passed = await one();
  expect(passed).toMatchObject([{ ai_check: "approved", ai_attempts: 1 }]);
  const pass = new URL(visitor.url()).searchParams.get("asr_c")!;
  expect((await visitor.request.get(`/api/book/${calendarId}/slots?asr_c=${pass}`)).status()).toBe(200);
  await ctx.close();

  // A custom HTML form's endpoint answers the same way, by input name.
  const other = `${unique("html")}@gmail.com`;
  const html = (answer: string, review?: string) => page.request.post(`/api/forms/${formId}/headless`, { data: { fields: { first_name: "Ravi", email: other, what_does_your_business_do: answer }, review } });
  const no = await html("asdf");
  expect(no.status()).toBe(422);
  const body = (await no.json()) as { errors: Record<string, string>; review: { token: string; final: boolean; fixesLeft: number } };
  expect(body).toMatchObject({ errors: { what_does_your_business_do: "Please describe your business properly." }, review: { final: false, fixesLeft: 3 } });
  for (let i = 0; i < 2; i++) expect((await html("asdf", body.review.token)).status()).toBe(422);
  expect(await (await html("asdf", body.review.token)).json()).toMatchObject({ review: { final: true, token: null, message: expect.stringContaining("can't take this application forward") } });

  // The same on someone's own HTML page, in the browser: the wait, the reason at its input, then on to the booking page.
  const own = await browser.newContext({ viewport: MOBILE });
  const site = await own.newPage();
  await site.route(`${origin}/my-own-page`, (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><meta name="viewport" content="width=device-width"><body>
    <form data-asr-form="${formId}"><input name="first_name" aria-label="First"><input name="email" aria-label="Mail"><textarea name="what_does_your_business_do" aria-label="Business"></textarea><button type="submit">Apply</button></form>
    <script src="${origin}/forms.js"></script>` }));
  await site.goto(`${origin}/my-own-page`);
  await site.getByLabel("First").fill("Asha");
  await site.getByLabel("Mail").fill(`${unique("own")}@gmail.com`);
  await site.getByLabel("Business").fill("asdf");
  await site.getByRole("button", { name: "Apply" }).click();
  await expect(site.locator("[data-asr-reviewing]")).toBeVisible();
  await expect(site.locator('[data-asr-error="what_does_your_business_do"]')).toHaveText("Please describe your business properly.");
  await expect(site.locator("[data-asr-reviewing]")).toBeHidden();
  await site.getByLabel("Business").fill("I coach yoga teachers, forty paying clients so far");
  await site.getByRole("button", { name: "Apply" }).click();
  await site.waitForURL(/\/book\/.*asr_c=/);
  await expect(site.locator("[data-booking-gate]")).toHaveCount(0);
  await own.close();

  // The team sees why, and approves them anyway: they get an email or the team gets their link.
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions`);
  await expect(page.getByText("AI rejected", { exact: true })).toBeVisible();
  await expect(page.getByText("AI approved", { exact: true })).toBeVisible();
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions?ai=1`);
  await expect(page.getByText("AI approved", { exact: true })).toHaveCount(0);
  const [row] = await db`select s.id, s.contact_id from form_submissions s join contacts c on c.id = s.contact_id where s.form_id = ${formId} and c.email = ${other}`;
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions/${row!.id}`);
  await expect(page.getByTestId("ai-check")).toContainText("Please describe your business properly.");
  await page.getByRole("button", { name: "Approve anyway" }).click();
  await expect.poll(async () => (await db`select tags from contacts where id = ${row!.contact_id}`)[0]!.tags).toContain("ai-approved");
  // This account has no email set up, so the link is shown to copy.
  const link = (await page.getByRole("dialog").getByText(`/book/${calendarId}`).textContent())!;
  const again = await browser.newContext({ viewport: MOBILE });
  const second = await again.newPage();
  await second.goto(link);
  await expect(second.getByRole("heading", { name: "Strategy call" })).toBeVisible();
  await expect(second.locator("[data-booking-gate]")).toHaveCount(0);
  await again.close();
});
