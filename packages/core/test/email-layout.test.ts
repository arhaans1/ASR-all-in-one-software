import { describe, expect, it } from "vitest";
import { authEmails, type AuthHookPayload } from "../src/auth-emails";
import { DEFAULT_REMINDER_BODY, DEFAULT_REMINDER_SUBJECT } from "../src/calendar-notifications";
import { paidDocumentEmail, invoiceReminderEmail } from "../src/documents";
import { renderMarketingFooterHtml } from "../src/email-footer";
import { layoutFromPlain, renderAppEmail, splitPlainEmail } from "../src/email-layout";
import { invoiceEmail } from "../src/invoice-emails";
import { invitationEmail } from "../src/platform-email";
import { recurringInvoiceEmail } from "../src/recurring-invoices";

const brand = { name: "Smile Dental", logoUrl: "https://cdn.example.com/logo.png", primaryColor: "#0f766e" };
const httpLogo = { ...brand, logoUrl: "http://cdn.example.com/logo.png" };

function expectShell(html: string, text: string) {
  expect(html).toContain('width="600"');
  expect(html).toContain("max-width:600px");
  expect(html).toContain("display:none");
  expect(html).toContain("font-size:16px");
  expect(html).toContain('name="color-scheme"');
  expect(html).not.toMatch(/<link /);
  expect(html).not.toMatch(/@import|fonts\.google/);
  expect(text.trim().length).toBeGreaterThan(10);
}

const payload = (type: string): AuthHookPayload => ({
  user: { email: "asha@example.com" },
  email_data: { token: "123456", token_hash: "hash-a", redirect_to: "https://app.example.com/auth/confirm?next=/", email_action_type: type, token_new: "", token_hash_new: "" },
});

describe("shared email layout", () => {
  it("lifts one link into a bulletproof button and ignores http logos", () => {
    expect(splitPlainEmail("Hi,\n\nPay here:\nhttps://pay.example.com/i/1").button).toEqual({ label: "Pay now", url: "https://pay.example.com/i/1" });
    const { html } = renderAppEmail({
      subject: "Reset your password",
      heading: "Reset your password",
      paragraphs: ["Use the button to choose a new password."],
      button: { label: "Set a new password", url: "https://app.example.com/reset" },
      brandName: "Smile Dental",
      logoUrl: "http://cdn.example.com/x.png",
      brandColor: "#0f766e",
      reason: "You're receiving this because of your Smile Dental account.",
    });
    expect(html).toContain("v:roundrect");
    expect(html).toContain("#0f766e");
    expect(html).not.toContain("<img");
    expect(html).toContain("Smile Dental");
    expect(html).toContain("You're receiving this because");
  });

  const samples: { name: string; html: string; text: string; must: string }[] = [];

  it("renders every app-written email in the shared layout", () => {
    const target = { origin: "https://app.example.com", next: "/" };
    const reset = authEmails(payload("recovery"), target, brand)[0]!;
    const invite = authEmails(payload("invite"), target, brand)[0]!;
    const signup = authEmails(payload("signup"), target, brand)[0]!;
    const code = authEmails(payload("reauthentication"), target, brand)[0]!;
    const team = invitationEmail({ to: "riya@example.com", link: "https://app.example.com/invite/tok", agencyName: "Smile & Co", accountName: null, invitedBy: "Arjun", validDays: 7, brand });
    const plainInvite = invitationEmail({ to: "riya@example.com", link: "https://crm.example.com/invite/tok<en>", agencyName: "Smile & Co", accountName: null, invitedBy: "Arjun", validDays: 7 });
    const invoice = layoutFromPlain({ ...invoiceEmail({ kind: "invoice", first_name: "Asha", number: "INV-1", total: 118000, currency: "INR", business: "Smile Dental", invoice_number: null }, "https://crm.example.com/invoice/abc"), brandName: "Smile Dental", logoUrl: brand.logoUrl, address: "12 MG Road, Pune" });
    const credit = layoutFromPlain({ ...invoiceEmail({ kind: "credit_note", first_name: "Asha", number: "CN-1", total: 50000, currency: "INR", business: "Smile Dental", invoice_number: "INV-1" }, "https://crm.example.com/credit-note/abc"), brandName: "Smile Dental" });
    const paid = layoutFromPlain({ ...paidDocumentEmail({ kind: "invoice", number: "INV-9", total: 200000, currency: "INR", business: "Smile Dental", first_name: "Asha" }, "https://crm.example.com/d/9"), brandName: "Smile Dental", logoUrl: brand.logoUrl });
    const reminder = layoutFromPlain({ ...invoiceReminderEmail({ first_name: "Asha", number: "INV-2", due_date: "2026-12-20", days: -3, amount: 10000, currency: "INR", business: "Smile Dental", part: null }, "https://crm.example.com/d/2"), brandName: "Smile Dental" });
    const recurring = layoutFromPlain({ ...recurringInvoiceEmail({ first_name: "Asha", number: "INV-3", total: 30000, currency: "INR", due_date: "2026-12-31", business: "Smile Dental" }, "https://crm.example.com/d/3"), brandName: "Smile Dental" });
    const visit = layoutFromPlain({
      subject: DEFAULT_REMINDER_SUBJECT.replace("{{calendar}}", "Cleaning").replace("{{date_time}}", "Tuesday, 10:00 am"),
      body: DEFAULT_REMINDER_BODY.replace("{{first_name}}", "Asha").replace("{{calendar}}", "Cleaning").replace("{{date_time}}", "Tuesday, 10:00 am").replace("{{location}}", "12 MG Road").replace("{{manage_link}}", "https://crm.example.com/a/manage").replace("{{business}}", "Smile Dental"),
      brandName: "Smile Dental",
      logoUrl: brand.logoUrl,
      address: "12 MG Road, Pune",
    });
    const portal = layoutFromPlain({ subject: "Your sign-in link", body: "Hi Asha,\n\nUse this link to open your courses (it works for 24 hours):\nhttps://crm.example.com/learn/in\n\nIf you didn't ask for it, you can ignore this email.", brandName: "Smile Dental" });
    const workflow = layoutFromPlain({ subject: "Your visit tomorrow", body: "Hi Asha,\n\nSee you at 5pm.\n\nSmile Dental", brandName: "Smile Dental", logoUrl: brand.logoUrl });
    const notice = layoutFromPlain({ subject: "New response: Intake (Smile Dental)", body: "New response to \"Intake\" in Smile Dental.\n\nName: Asha\n\nOpen it: https://crm.example.com/s/1/contacts/2", brandName: "ASR Media Pro", reason: "You're receiving this notice from ASR Media Pro." });

    samples.push(
      { name: "password reset", html: reset.html!, text: reset.text, must: "hash-a" },
      { name: "auth invite", html: invite.html!, text: invite.text, must: "invited" },
      { name: "confirm email", html: signup.html!, text: signup.text, must: "Confirm" },
      { name: "sign-in code", html: code.html!, text: code.text, must: "123456" },
      { name: "team invite", html: team.html!, text: team.text, must: "Smile" },
      { name: "platform invite", html: plainInvite.html!, text: plainInvite.text, must: "tok&lt;en&gt;" },
      { name: "invoice", html: invoice.html, text: invoice.text, must: "INV-1" },
      { name: "credit note", html: credit.html, text: credit.text, must: "CN-1" },
      { name: "paid receipt", html: paid.html, text: paid.text, must: "INV-9" },
      { name: "payment reminder", html: reminder.html, text: reminder.text, must: "INV-2" },
      { name: "recurring invoice", html: recurring.html, text: recurring.text, must: "INV-3" },
      { name: "appointment reminder", html: visit.html, text: visit.text, must: "Cleaning" },
      { name: "course sign-in", html: portal.html, text: portal.text, must: "courses" },
      { name: "workflow plain", html: workflow.html, text: workflow.text, must: "5pm" },
      { name: "form notice", html: notice.html, text: notice.text, must: "Intake" },
    );

    for (const sample of samples) {
      expectShell(sample.html, sample.text);
      expect(sample.html + sample.text).toContain(sample.must);
    }
    expect(reset.html).toContain('src="https://cdn.example.com/logo.png"');
    expect(reset.html).toContain('alt="Smile Dental"');
    expect(reset.html).toContain("v:roundrect");
    expect(reset.html).toContain("Reset password");
    expect(visit.html).toContain("View booking");
    expect(visit.html).toContain("Reschedule or cancel");
    expect(visit.html).not.toContain("Can't make it");
    expect(visit.html).not.toContain(">Open<");
    expect(invoice.html).toContain("View invoice");
    expect(invoice.html).not.toMatch(/INV-1042:/);
    expect(invoice.html).toContain("line-height:1.6");
    expect(workflow.html).not.toContain("Unsubscribe");
    expect(workflow.html).toContain("Thanks,");
    expect(plainInvite.html).toContain("Smile &amp; Co");
    expect(plainInvite.html).toContain("Accept invitation");
    const noLogo = layoutFromPlain({ subject: "Hello", body: "Hi Asha,\n\nSee you then.", brandName: "Smile Dental", logoUrl: null });
    expect(noLogo.html).not.toContain("<img");
    expect(noLogo.html).toContain("font-weight:700");
    expect(noLogo.html).toContain("Smile Dental");
    expect(authEmails(payload("signup"), target, httpLogo)[0]!.html).not.toContain("<img");
  });
});

describe("logos in dark mode", () => {
  it("puts the logo on a white panel that Gmail's dark mode doesn't invert", () => {
    const { html } = layoutFromPlain({ subject: "Hello", body: "Hi Asha", brandName: "Smile Dental", logoUrl: "https://cdn.example.com/logo.png" });
    expect(html).toMatch(/class="email-logo-panel"[^>]*bgcolor="#ffffff"[^>]*background-image:linear-gradient\(#ffffff,#ffffff\)/);
    expect(html).toContain('class="email-logo-light" src="https://cdn.example.com/logo.png"');
    // Without a dark-mode logo nothing swaps, so the panel stays white in dark mode too.
    expect(html).not.toContain("email-logo-dark\"");
    expect(html).not.toContain("email-logo-swap\"");
  });

  it("with a dark-mode logo, mail apps in dark mode show it without the panel; others keep the normal logo", () => {
    const { html } = layoutFromPlain({ subject: "Hello", body: "Hi Asha", brandName: "Smile Dental", logoUrl: "https://cdn.example.com/logo.png", logoDarkUrl: "https://cdn.example.com/logo-dark.png" });
    expect(html).toContain('class="email-logo-panel email-logo-swap"');
    expect(html).toMatch(/<div class="email-logo-dark" style="display:none;[^"]*mso-hide:all"><img class="email-logo-dark-img" src="https:\/\/cdn\.example\.com\/logo-dark\.png"/);
    const dark = html.slice(html.indexOf("@media (prefers-color-scheme: dark)"), html.indexOf("</style>"));
    expect(dark).toContain(".email-logo-swap .email-logo-light { display: none !important; }");
    expect(dark).toContain(".email-logo-swap .email-logo-dark { display: block !important;");
    // An http dark logo is ignored.
    expect(layoutFromPlain({ subject: "Hello", body: "Hi", brandName: "S", logoUrl: "https://cdn.example.com/logo.png", logoDarkUrl: "http://x.test/d.png" }).html).not.toContain("x.test");
  });

  it("the marketing footer's logo gets the panel too", () => {
    const html = renderMarketingFooterHtml({ businessName: "Smile Dental", unsubscribeUrl: "https://crm.example.com/u/1", logoUrl: "https://cdn.example.com/logo.png", logoDarkUrl: "https://cdn.example.com/logo-dark.png" });
    expect(html).toContain("email-logo-panel email-logo-swap");
    expect(html).toContain("https://cdn.example.com/logo-dark.png");
  });
});
