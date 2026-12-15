import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/FORMS.md "Fill in from the link": a form's link carries answers (?first_name=…&email=…), like GoHighLevel's
// query-string prefill. On the hosted link, in an embed on another site (the page's own parameters, through forms.js),
// only values that fit; the Share card has the link with the contact's merge tags.
const field = (id: string, kind: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  label,
  placeholder: null,
  required: false,
  options: [],
  customFieldKey: null,
  param: null,
  showIf: null,
  ...extra,
});

test("forms fill in from the link: hosted, embedded, and the Share card's merge-tag link", async ({ page, browser, baseURL }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Prefill");
  const fields = [
    field("fn", "first_name", "First name"),
    field("em", "email", "Email", { required: true }),
    field("ph", "phone", "Phone"),
    field("plan", "select", "Plan", { options: ["Starter", "Growth"] }),
    field("ways", "checkboxes", "Reach me by", { options: ["Email", "WhatsApp", "Calls"] }),
    field("when", "date", "Start date"),
    field("src", "hidden", "Source", { param: "utm_source" }),
  ];
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings)
    values (${agencyId}, ${subAccountId}, 'Prefilled', ${db.json(fields)}, ${db.json({ validateLeads: false })}) returning id`;
  const formId = form!.id as string;

  // Hosted link: an unencoded merge tag's "+" (email, phone) comes back; a choice in any case; a bad date is left out.
  const visitor = await browser.newPage();
  const email = `${unique("asha")}+news@example.com`;
  await visitor.goto(`/f/${formId}?first_name=Asha&email=${email}&phone=+919845012345&plan=growth&ways=email,calls,fax&when=31/12/2026&utm_source=whatsapp`);
  await expect(visitor.getByRole("textbox", { name: "First name" })).toHaveValue("Asha");
  await expect(visitor.getByRole("textbox", { name: "Email*" })).toHaveValue(email);
  await expect(visitor.getByRole("textbox", { name: "Phone" })).toHaveValue("+919845012345");
  await expect(visitor.getByRole("combobox", { name: "Plan" })).toHaveValue("Growth");
  await expect(visitor.getByRole("checkbox", { name: "Email" })).toBeChecked();
  await expect(visitor.getByRole("checkbox", { name: "Calls" })).toBeChecked();
  await expect(visitor.getByRole("checkbox", { name: "WhatsApp" })).not.toBeChecked();
  await expect(visitor.getByLabel("Start date")).toHaveValue("");
  // The visitor can still change what was filled in; it is sent like typed answers.
  await visitor.getByRole("textbox", { name: "First name" }).fill("Ashwini");
  await visitor.getByRole("button", { name: "Submit" }).click();
  const contact = await eventually(async () => (await db`select first_name, phone from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  expect(contact).toMatchObject({ first_name: "Ashwini", phone: "+919845012345" });
  const [sub] = await db`select answers, tracking, meta from form_submissions where form_id = ${formId} order by created_at desc limit 1`;
  const answer = (label: string) => (sub!.answers as { label: string; value: string }[]).find((a) => a.label === label)?.value;
  expect(answer("Plan")).toBe("Growth");
  expect(answer("Reach me by")).toMatch(/Email.*Calls/);
  // Hidden UTM fields go with the submission's tracking (not stored twice as answers).
  expect({ ...(sub!.meta as object), ...(sub!.tracking as object) }).toMatchObject({ utm_source: "whatsapp" });
  await visitor.close();

  // Embedded on another site: the frame's address is the same for everyone, so the page's own parameters fill it in.
  const html = `<!doctype html><html><body><div data-asr-embed="${formId}"></div><script src="${baseURL}/forms.js"></script></body></html>`;
  const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const { port } = site.address() as AddressInfo;
  try {
    const embedded = await browser.newPage();
    await embedded.goto(`http://127.0.0.1:${port}/offer?first_name=Ravi&email=ravi@example.com&plan=Starter`);
    const frame = embedded.frameLocator("iframe");
    await expect(frame.getByRole("textbox", { name: "First name" })).toHaveValue("Ravi");
    await expect(frame.getByRole("textbox", { name: "Email*" })).toHaveValue("ravi@example.com");
    await expect(frame.getByRole("combobox", { name: "Plan" })).toHaveValue("Starter");
    await embedded.close();
  } finally {
    site.close();
  }

  // The Share card: the link with each contact's own details as merge tags, and each question's parameter.
  await page.goto(`/s/${subAccountId}/forms/${formId}`);
  const link = page.getByTestId("prefill-link").getByRole("textbox");
  await expect(link).toHaveValue(`${baseURL}/f/${formId}?first_name={{contact.first_name}}&email={{contact.email}}&phone={{contact.phone}}`);
  await page.getByText("Plan", { exact: true }).first().click();
  await expect(page.getByTestId("prefill-param").first()).toContainText("?plan=");
});
