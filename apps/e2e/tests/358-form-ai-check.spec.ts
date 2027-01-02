import { expect, test, type Page } from "@playwright/test";
import { db, eventually, mailText, newWorkspace, sentTo, signUp, unique } from "./helpers";

// docs/FORMS.md "AI answer check": after submit the AI (a stand-in here) reads the answers; only real, qualified leads
// reach the booking page. The others fix their answers on the spot, or the team approves them.
const MOBILE = { width: 390, height: 844 };
/** The super admin turned it on for the agency, and the agency for the account. */
const allow = async (agencyId: string, subAccountId: string) => {
  await db`insert into agency_ai_lead_checks (agency_id, enabled) values (${agencyId}, true)`;
  await db`insert into sub_account_lead_checks (agency_id, sub_account_id, ai) values (${agencyId}, ${subAccountId}, true)`;
};
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("AI answer check: review, fix, pass to the booking page, the gate, and Approve anyway", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiCheck");
  await allow(agencyId, subAccountId);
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
  await page.getByLabel("Good and bad applicants").fill("Coaches who already have paying clients.");
  await expect(page.locator("[data-ai-key-missing]")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect.poll(async () => (await db`select settings->'aiCheck' as ai from forms where id = ${formId}`)[0]!.ai).toEqual({ enabled: true, instructions: "Coaches who already have paying clients.", model: "" });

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
  await expect(page.getByText("AI approved", { exact: true })).toHaveCount(2);
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions?ai=1`);
  await expect(page.getByText("AI approved", { exact: true })).toHaveCount(0);
  const [row] = await db`select s.id, s.contact_id from form_submissions s join contacts c on c.id = s.contact_id where s.form_id = ${formId} and c.email = ${other}`;
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions/${row!.id}`);
  await expect(page.getByTestId("ai-check")).toContainText("Please describe your business properly.");
  // On a phone the badge, the explanation and the buttons are under each other, each with the card's whole width.
  await page.setViewportSize(MOBILE);
  const box = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!;
  const verdict = page.getByTestId("ai-check");
  const [badge, why, wrong] = [await box(verdict.getByText("AI rejected")), await box(verdict.getByText(/They saw the reasons below/)), await box(page.getByRole("button", { name: "Wrong call" }))];
  expect(why.y).toBeGreaterThanOrEqual(badge.y + badge.height);
  expect(wrong.y).toBeGreaterThanOrEqual(why.y + why.height);
  expect(why.width).toBeGreaterThan(250);
  expect(await noSideScroll(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Approve anyway" }).click();
  await expect(page.getByText("Approved. We emailed them their next step.")).toBeVisible();
  await expect(page.getByTestId("ai-check")).toContainText("Approved by the team");
  expect((await db`select tags from contacts where id = ${row!.contact_id}`)[0]!.tags).toContain("ai-approved");
  const mail = await eventually(async () => (await sentTo("ses")).map((m) => mailText(m)).find((m) => m.includes(calendarId) && m.includes("asr_c=")), "the approval email");
  const emailed = new RegExp(`https?://[^\\s"'<>]*${calendarId}[^\\s"'<>]*asr_c=[\\w.%-]+`).exec(mail)![0].replace(/&amp;/g, "&");

  // Someone without an email: the link stays on screen to copy.
  expect((await page.request.post(`/api/forms/${formId}/headless`, { data: { fields: { first_name: "Meera", email: `${unique("no")}@gmail.com`, what_does_your_business_do: "asdf" } } })).status()).toBe(422);
  const [third] = await db`select s.id, s.contact_id from form_submissions s join contacts c on c.id = s.contact_id where s.form_id = ${formId} and c.first_name = 'Meera'`;
  await db`update contacts set email = null where id = ${third!.contact_id}`;
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions/${third!.id}`);
  await page.getByRole("button", { name: "Approve anyway" }).click();
  const shown = (await page.getByRole("dialog").getByText(`/book/${calendarId}`).textContent())!;
  expect(shown).toContain("asr_c=");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).last().click();
  await expect(page.getByTestId("ai-check")).toContainText("Approved by the team");

  const again = await browser.newContext({ viewport: MOBILE });
  const second = await again.newPage();
  await second.goto(emailed);
  await expect(second.getByRole("heading", { name: "Strategy call" })).toBeVisible();
  await expect(second.locator("[data-booking-gate]")).toHaveCount(0);
  await again.close();
});

test("the check in a page's pop-up form, next to a booking calendar: fixing the answer opens the calendar", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiCheckPopup");
  await allow(agencyId, subAccountId);
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("Claude (Anthropic) API key").fill(`sk-ant-e2e-${"k".repeat(24)}WXYZ`);
  await page.getByRole("button", { name: "Save Claude (Anthropic) key" }).click();
  await expect(page.getByText("Claude (Anthropic) key saved.")).toBeVisible();
  const [cal] = await db`insert into calendars (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Strategy call') returning id`;
  const field = (id: string, kind: string, label: string) => ({ id, kind, label, placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null });
  const [f] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings, status) values (${agencyId}, ${subAccountId}, 'Apply',
    ${db.json([field("name", "first_name", "First name"), field("email", "email", "Email"), field("biz", "textarea", "What does your business do?")])},
    ${db.json({ validateLeads: false, successMessage: "You're in. Pick a time.", aiCheck: { enabled: true, instructions: "Coaches with paying clients." } })}, 'active') returning id`;
  const content = {
    theme: { primaryColor: "#0e7490", style: "light", font: "sans" },
    seo: { title: "Apply", description: "" },
    sections: [
      { id: "c1", type: "cta", heading: "Work with us", subheading: null, ctaLabel: "Apply now", ctaHref: "#popup" },
      { id: "b1", type: "booking", heading: "Book your call", subheading: null, calendarId: cal!.id },
    ],
    popup: { heading: "Apply", subheading: null, formId: f!.id },
  };
  await db`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
    values (${agencyId}, ${subAccountId}, 'Apply', 'apply-page', ${db.json(content)}, ${db.json(content)}, now())`;
  const ctx = await browser.newContext({ viewport: MOBILE });
  const visitor = await ctx.newPage();
  await visitor.goto(`/p/${subAccountId}/apply-page`);
  await expect(visitor.getByText("Please fill in our application form first")).toBeVisible();
  await visitor.getByText("Apply now").first().click();
  const popup = visitor.getByRole("dialog");
  await popup.getByLabel("First name").fill("Neha");
  await popup.getByLabel("Email").fill(`${unique("pop")}@gmail.com`);
  await popup.getByLabel("What does your business do?").fill("asdf");
  await popup.locator(".asr-submit").click();
  await expect(popup.getByText("Your application is being reviewed…")).toBeVisible();
  await expect(popup.getByText("Please describe your business properly.")).toBeVisible();
  await popup.getByLabel("What does your business do?").fill("I coach dentists and have twelve paying clients");
  await popup.getByRole("button", { name: "Send again" }).click();
  await expect(popup.getByText("You're in. Pick a time.")).toBeVisible();
  // The calendar further down the same page opens without a reload.
  await expect(visitor.getByText("Please fill in our application form first")).toHaveCount(0);
  expect(await noSideScroll(visitor)).toBe(true);
  await ctx.close();
});

test("training: switched on in Agency settings, 'Wrong call' teaches the AI, and examples can be edited and deleted", async ({ page }) => {
  test.slow();
  const { agencyId, subAccountId } = await newWorkspace(page, "AiTrain");
  const field = (id: string, kind: string, label: string) => ({ id, kind, label, placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null });
  const [f] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings, status) values (${agencyId}, ${subAccountId}, 'Apply',
    ${db.json([field("name", "first_name", "First name"), field("email", "email", "Email"), field("biz", "textarea", "What does your business do?")])},
    ${db.json({ validateLeads: false, aiCheck: { enabled: false, instructions: "" } })}, 'active') returning id`;
  const formId = f!.id as string;
  const builder = `/s/${subAccountId}/forms/${formId}`;

  // Off for the agency, then off for the account, then the agency turns the account on.
  await page.goto(builder);
  await expect(page.locator('[data-ai-check-off="agency_off"]')).toBeVisible();
  await expect(page.getByLabel("AI answer check")).toBeDisabled();
  await db`insert into agency_ai_lead_checks (agency_id, enabled) values (${agencyId}, true)`;
  await page.reload();
  await page.locator('[data-ai-check-off="account_off"]').getByRole("link", { name: "Turn it on in Agency settings" }).click();
  const card = page.locator("#ai-lead-check");
  await card.getByRole("switch", { name: "AI answer check for AiTrain Clinic" }).check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select ai from sub_account_lead_checks where sub_account_id = ${subAccountId}`)[0]?.ai).toBe(true);

  // No key yet: a note says so. With one, pick a model.
  await page.goto(builder);
  await page.getByLabel("AI answer check").check();
  await expect(page.getByRole("link", { name: "Connect your AI key" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("Claude (Anthropic) API key").fill(`sk-ant-e2e-${"k".repeat(24)}WXYZ`);
  await page.getByRole("button", { name: "Save Claude (Anthropic) key" }).click();
  await expect(page.getByText("Claude (Anthropic) key saved.")).toBeVisible();
  await page.goto(builder);
  await page.getByLabel("AI answer check").check();
  await page.getByLabel("Good and bad applicants").fill("Trainers with paying clients.");
  await page.getByLabel("AI model").selectOption("claude-sonnet-5-5");
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect.poll(async () => (await db`select settings->'aiCheck' as ai from forms where id = ${formId}`)[0]!.ai).toMatchObject({ enabled: true, model: "claude-sonnet-5-5" });

  const apply = (name: string) => page.request.post(`/api/forms/${formId}/headless`, { data: { fields: { first_name: name, email: `${unique("t")}@gmail.com`, what_does_your_business_do: "ASDF training" } } });
  expect((await apply("Neha")).status()).toBe(422);
  const asked = (await sentTo("anthropic")).filter((r) => JSON.stringify(r.body).includes("Trainers with paying clients."));
  expect((asked.at(-1)!.body as { model: string }).model).toBe("claude-sonnet-5-5");

  // "Wrong call" on the contact's timeline, as an example only.
  const [row] = await db`select id, contact_id from form_submissions where form_id = ${formId}`;
  await page.goto(`/s/${subAccountId}/contacts/${row!.contact_id}`);
  const item = page.locator(`[data-submission="${row!.id}"]`);
  if (!(await item.getByRole("button", { name: "Wrong call" }).isVisible())) await item.getByRole("button").first().click();
  await item.getByRole("button", { name: "Wrong call" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Approve: this is a good lead")).toBeChecked();
  await dialog.getByLabel("Why? (a short reason)").fill("ASDF is a real training company");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Thanks, the AI will learn from this.")).toBeVisible();
  expect((await db`select ai_check from form_submissions where id = ${row!.id}`)[0]!.ai_check).toBe("rejected");

  // On the response's page the button says "Corrected" as soon as it's saved, even when the page's refresh never arrives.
  await db`delete from form_ai_corrections where submission_id = ${row!.id}`;
  await page.goto(`${builder}/submissions/${row!.id}`);
  await page.route(/[?&]_rsc=/, (r) => r.abort());
  await page.getByRole("button", { name: "Wrong call" }).click();
  await dialog.getByLabel("Why? (a short reason)").fill("ASDF is a real training company");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Corrected" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Wrong call" })).toHaveCount(0);
  await page.unroute(/[?&]_rsc=/);

  // The next one like it passes.
  expect((await apply("Ravi")).status()).toBe(200);

  // Turned down by the team from Submissions: that lead is rejected now.
  const [second] = await db`select id from form_submissions where form_id = ${formId} and ai_check = 'approved'`;
  await page.goto(`${builder}/submissions/${second!.id}`);
  await page.getByRole("button", { name: "Wrong call" }).click();
  await dialog.getByLabel("Why? (a short reason)").fill("Only wants a job");
  await dialog.getByLabel(/Also reject this lead now/).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("ai-check")).toContainText("Rejected by the team.");
  await expect(page.getByRole("button", { name: "Corrected" })).toBeVisible();

  // The training section lists both; edit one, delete the other. It fits a phone.
  await page.setViewportSize(MOBILE);
  await page.goto(builder);
  const list = page.getByTestId("ai-examples");
  await expect(list.locator("[data-ai-example]")).toHaveCount(2);
  expect(await noSideScroll(page)).toBe(true);
  const first = list.locator("[data-ai-example]").filter({ hasText: "Only wants a job" });
  await first.getByRole("button", { name: "Edit" }).click();
  await dialog.getByLabel("Why? (a short reason)").fill("Looking for a job, not for help");
  await dialog.getByRole("button", { name: "Save example" }).click();
  await expect(list.getByText("Looking for a job, not for help")).toBeVisible();
  await list.locator("[data-ai-example]").filter({ hasText: "ASDF is a real training company" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete example" }).click();
  await expect(list.locator("[data-ai-example]")).toHaveCount(1);
  expect((await apply("Asha")).status()).toBe(422);
});

test("a new form shows the check with the rest of Lead quality, and agency admins choose the subaccounts", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiAdmin");
  await db`insert into agency_ai_lead_checks (agency_id, enabled) values (${agencyId}, true)`;
  await page.goto(`/s/${subAccountId}/forms`);
  // Every state the page shows while the new form opens.
  await page.evaluate(() => {
    const seen = ((window as unknown as { seen: string[] }).seen = []) as string[];
    new MutationObserver(() => {
      const text = document.body.textContent ?? "";
      if (text.includes("Lead quality")) seen.push(text.includes("AI answer check") ? "with" : "without");
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Form name").fill("Apply");
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await expect(page.getByLabel("AI answer check")).toBeVisible();
  expect([...new Set(await page.evaluate(() => (window as unknown as { seen: string[] }).seen))]).toEqual(["with"]);

  const person = async (role: string) => {
    const p = await (await browser.newContext({ viewport: MOBILE })).newPage();
    const email = `${unique(role)}@e2e.test`;
    await signUp(p, "Asha", email);
    const [u] = await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
    await db`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${u!.id}, 'staff')`;
    await db`update memberships set role_id = (select id from roles where key = ${role} and agency_id is null) where user_id = ${u!.id} and agency_id = ${agencyId} and sub_account_id is null`;
    return p;
  };
  const admin = await person("agency_admin");
  await admin.goto(`/agency/${agencyId}/ai`);
  await admin.getByRole("link", { name: "AI answer check" }).click();
  const card = admin.locator("#ai-lead-check");
  await card.getByRole("switch", { name: "AI answer check for AiAdmin Clinic" }).check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select ai from sub_account_lead_checks where sub_account_id = ${subAccountId}`)[0]?.ai).toBe(true);
  await expect(admin.locator("#lead-check-accounts")).toHaveCount(0);
  expect(await noSideScroll(admin)).toBe(true);
  const staff = await person("agency_staff");
  await staff.goto(`/agency/${agencyId}/settings`);
  await expect(staff).toHaveURL(/no-access/);
});
