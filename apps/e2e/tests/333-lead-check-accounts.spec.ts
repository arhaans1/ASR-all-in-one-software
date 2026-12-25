import { expect, test } from "@playwright/test";
import { createClientAccount, db, newWorkspace, sentTo, unique } from "./helpers";

// docs/FORMS.md "Which subaccounts use the paid checks": the agency's paid email and phone checks run only for the
// subaccounts switched on in Agency settings; the free checks run for every one.
test("agency settings: paid email and phone checks run only in the chosen subaccounts", async ({ page }) => {
  const { agencyId, subAccountId: clinic } = await newWorkspace(page, "PaidChecks");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for a second client account
  const spa = await createClientAccount(page, agencyId, "Glow Spa");
  const field = (id: string, kind: string, label: string) => ({ id, kind, label, placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null });
  const newForm = async (sub: string) => {
    const fields = [field("email", "email", "Email"), field("phone", "phone", "Phone")];
    const [f] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings, status)
      values (${agencyId}, ${sub}, 'Enquiry', ${db.json(fields)}, ${db.json({ validateLeads: true })}, 'active') returning id`;
    return f!.id as string;
  };
  const [clinicForm, spaForm] = [await newForm(clinic), await newForm(spa)];
  /** Submits a form; returns the answer and which paid services were asked about this lead. */
  const submit = async (formId: string, email = `${unique("lead")}@gmail.com`) => {
    const n = String(Math.floor(Math.random() * 90_000) + 10_000);
    const res = await page.request.post(`/api/forms/${formId}/submit`, { data: { values: { email, phone: `98450${n}` } } });
    const asked = {
      email: (await sentTo("neverbounce")).some((r) => r.path.includes(encodeURIComponent(email))),
      phone: (await sentTo("twilio")).some((r) => r.path.includes(`98450${n}`)),
    };
    return { status: res.status(), asked };
  };

  // Nothing set up: the scope can't be chosen yet.
  await page.goto(`/agency/${agencyId}/settings`);
  await expect(page.getByLabel("Email checking runs on")).toBeDisabled();
  const mail = page.locator("form").filter({ has: page.getByLabel("API key") });
  await mail.getByLabel("Service").selectOption("neverbounce");
  await mail.getByLabel("API key").fill("nb-e2e-secret-98761234");
  await mail.getByLabel("Check mailboxes when forms are submitted").check();
  await mail.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Email checking runs on")).toBeEnabled();
  const phone = page.locator("form").filter({ has: page.getByLabel("Twilio Account SID") });
  await phone.getByLabel("Twilio Account SID").fill(`AC${"0123456789abcdef".repeat(2)}`);
  await phone.getByLabel("Twilio Auth Token").fill("e2e-twilio-token-secret-5678");
  await phone.getByLabel("Check phone numbers when forms are submitted").check();
  await phone.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Phone verification runs on")).toBeEnabled();

  // Clients start off: no paid lookups, and the free checks still refuse a throwaway address.
  const card = page.locator("#lead-check-accounts");
  const clinicEmail = card.getByRole("switch", { name: "Email checking for PaidChecks Clinic" });
  const clinicPhone = card.getByRole("switch", { name: "Phone verification for PaidChecks Clinic" });
  await expect(clinicEmail).not.toBeChecked();
  await expect(clinicPhone).not.toBeChecked();
  await expect(card.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(await submit(clinicForm)).toEqual({ status: 200, asked: { email: false, phone: false } });
  expect((await submit(clinicForm, `${unique("x")}@mailinator.com`)).status).toBe(422);

  // One client on for both checks: only its forms are checked.
  await clinicEmail.check();
  await clinicPhone.check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => await db`select sub_account_id, email, phone from sub_account_lead_checks where agency_id = ${agencyId}`).toEqual([{ sub_account_id: clinic, email: true, phone: true }]);
  await page.reload();
  await expect(clinicEmail).toBeChecked();
  await expect(card.getByRole("switch", { name: "Email checking for Glow Spa" })).not.toBeChecked();
  expect(await submit(clinicForm)).toEqual({ status: 200, asked: { email: true, phone: true } });
  expect(await submit(spaForm)).toEqual({ status: 200, asked: { email: false, phone: false } });

  // The form's Lead quality card says so, and links to the setting.
  await page.goto(`/s/${clinic}/forms/${clinicForm}`);
  await expect(page.locator("[data-paid-checks]")).toContainText("Paid email checking: On");
  await page.goto(`/s/${spa}/forms/${spaForm}`);
  const note = page.locator("[data-paid-checks]");
  await expect(note).toContainText("Paid email checking: Off for this subaccount in Agency settings");
  await expect(note).toContainText("The free checks above still run.");
  await expect(note.getByRole("link", { name: "Change it in Agency settings" })).toHaveAttribute("href", `/agency/${agencyId}/settings#lead-check-accounts`);

  // "All subaccounts" for the phone check only.
  await page.goto(`/agency/${agencyId}/settings`);
  await card.getByLabel("Phone verification runs on").selectOption("all");
  await expect(card.getByRole("switch", { name: "Phone verification for Glow Spa" })).toBeDisabled();
  await card.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select scope from agency_phone_checkers where agency_id = ${agencyId}`)[0]!.scope).toBe("all");
  expect(await submit(spaForm)).toEqual({ status: 200, asked: { email: false, phone: true } });
});
