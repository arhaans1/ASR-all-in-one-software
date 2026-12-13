import { contacts, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createHtmlPage, createSubAccount, detectHtmlForms, getForm, getPage, listForms, saveHtmlPage, submitHeadlessForm } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

const ASSESSMENT = `<!doctype html><html><body>
<form data-asr-form="auto" data-asr-form-name="Business assessment">
  <div data-asr-step>
    <label>Your name <input name="name" required></label>
    <label for="em">Email</label><input id="em" name="email" type="email" required>
    <input name="whatsapp" type="tel" placeholder="WhatsApp number">
    <input type="hidden" name="phone_country" value="IN">
    <input type="hidden" name="utm_source"><input type="hidden" name="_hp">
    <input type="hidden" name="source" value="assessment">
    <button type="button" data-asr-next>Next</button>
  </div>
  <div data-asr-step>
    <fieldset><legend>Monthly revenue?</legend>
      <label><input type="radio" name="revenue" value="Under 1L" required> Under 1L</label>
      <label><input type="radio" name="revenue" value="1L to 5L"> 1L to 5L</label>
      <label><input type="radio" name="revenue" value="5L+"> 5L+</label>
    </fieldset>
    <select name="team_size" aria-label="Team size"><option value="">Choose…</option><option>Just me</option><option value="2-10">2 to 10</option></select>
    <fieldset><legend>Where do leads come from?</legend>
      <label><input type="checkbox" name="channels" value="Meta ads"> Meta ads</label>
      <label><input type="checkbox" name="channels" value="Referrals"> Referrals</label>
    </fieldset>
    <textarea name="biggest_problem" placeholder="Your biggest problem"></textarea>
    <label><input type="checkbox" name="consent" required> I agree to be contacted</label>
    <button type="submit">See my score</button>
  </div>
</form></body></html>`;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Grow Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("forms from custom HTML", () => {
  it("reads inputs, labels, choices and kinds from the HTML", () => {
    const [form, ...rest] = detectHtmlForms(ASSESSMENT);
    expect(rest).toEqual([]);
    expect(form!.ref).toBe("auto");
    expect(form!.name).toBe("Business assessment");
    const by = Object.fromEntries(form!.inputs.map((i) => [i.name, i]));
    expect(Object.keys(by)).toEqual(["name", "email", "whatsapp", "source", "revenue", "team_size", "channels", "biggest_problem", "consent"]);
    expect(by.name).toMatchObject({ kind: "full_name", label: "Your name", required: true });
    expect(by.email).toMatchObject({ kind: "email", label: "Email", required: true });
    expect(by.whatsapp).toMatchObject({ kind: "phone", label: "WhatsApp number" });
    expect(by.source).toMatchObject({ kind: "hidden" });
    expect(by.revenue).toMatchObject({ kind: "radio", label: "Monthly revenue?", required: true, options: ["Under 1L", "1L to 5L", "5L+"] });
    expect(by.team_size).toMatchObject({ kind: "select", label: "Team size", options: ["Just me", "2-10"] });
    expect(by.channels).toMatchObject({ kind: "checkboxes", label: "Where do leads come from?", options: ["Meta ads", "Referrals"] });
    expect(by.biggest_problem).toMatchObject({ kind: "textarea", label: "Your biggest problem" });
    expect(by.consent).toMatchObject({ kind: "consent", label: "I agree to be contacted", required: true });
    expect(detectHtmlForms('<form><input name="email"></form><form data-asr-form="x"></form>')).toEqual([{ ref: "x", name: null, inputs: [], outcomes: null }]);
  });

  it("creates the form on first save, puts its id in the page, and saves answers on the contact", async () => {
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Assessment", html: ASSESSMENT }));
    expect(page.forms).toHaveLength(1);
    const [sync] = page.forms;
    expect(sync).toMatchObject({ name: "Business assessment", created: true, warnings: [] });
    const formId = sync!.formId!;
    expect(page.html).toContain(`data-asr-form="${formId}"`);
    expect(page.html).not.toContain('data-asr-form="auto"');
    const stored = await as((tx) => getPage(tx, subAccountId, page.id));
    expect(stored!.content.html).toContain(`data-asr-form="${formId}"`);
    expect(sync!.fields.map((f) => [f.input, f.contactField])).toEqual([
      ["name", "full_name"],
      ["email", "email"],
      ["whatsapp", "phone"],
      ["source", null],
      ["revenue", "custom field revenue"],
      ["team_size", "custom field team_size"],
      ["channels", "custom field channels"],
      ["biggest_problem", "custom field biggest_problem"],
      ["consent", null],
    ]);

    const form = await as((tx) => getForm(tx, subAccountId, formId));
    expect(form!.fields.find((f) => f.kind === "hidden")).toMatchObject({ param: "source" });

    const answers = { name: "Asha Rao", email: "asha@example.com", whatsapp: "98201 45367", phone_country: "IN", revenue: "1L to 5L", team_size: "2-10", channels: ["Meta ads", "Referrals"], biggest_problem: "No time", consent: "on", source: "assessment" };
    const res = await anon((tx) =>
      submitHeadlessForm(tx, formId, answers, {}, { resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }] }),
    );
    const [contact] = await t.admin.select().from(contacts).where(eq(contacts.id, res.contactId!));
    expect(contact).toMatchObject({ firstName: "Asha", lastName: "Rao", email: "asha@example.com" });
    expect(contact!.customFields).toMatchObject({ revenue: "1L to 5L", team_size: "2-10", biggest_problem: "No time" });

    // Saving again keeps the same form; a new input becomes a new field; a dropped required input stops being required.
    const next = page.html.replace('<textarea name="biggest_problem"', '<input name="city" placeholder="Your city"><textarea name="biggest_problem"').replace(/<fieldset><legend>Monthly revenue\?[\s\S]*?<\/fieldset>/, "");
    const saved = await as((tx) => saveHtmlPage(tx, subAccountId, page.id, next));
    expect(saved.forms[0]).toMatchObject({ formId, created: false, updated: true });
    expect(saved.forms[0]!.warnings).toEqual(['"Monthly revenue?" isn\'t in the HTML, so it\'s no longer required.']);
    const after = await as((tx) => getForm(tx, subAccountId, formId));
    expect(after!.fields.map((f) => f.label)).toContain("Your city");
    expect(after!.fields.find((f) => f.label === "Monthly revenue?")?.required).toBe(false);

    // Nothing new: no update.
    const again = await as((tx) => saveHtmlPage(tx, subAccountId, page.id, next));
    expect(again.forms[0]).toMatchObject({ formId, updated: false, warnings: [] });
  });

  it("takes scores and outcomes from the HTML; the score picks the outcome's page", async () => {
    const html = `<form data-asr-form="auto" data-asr-form-name="Quiz" data-asr-outcomes='[{"label":"Cold","min":0,"max":3,"redirect_url":"https://example.com/cold"},{"label":"Hot","min":4,"max":100,"redirect_url":"https://example.com/hot","tags":["hot lead"]}]'>
      <input name="email" type="email" required>
      <label><input type="radio" name="budget" value="Low" data-asr-score="0"> Low</label>
      <label><input type="radio" name="budget" value="High" data-asr-score="3"> High</label>
      <select name="when"><option value="">When?</option><option data-asr-score="2">Now</option><option data-asr-score="-1">Later</option></select>
    </form>`;
    const [d] = detectHtmlForms(html);
    expect(d!.inputs.find((i) => i.name === "budget")!.scores).toEqual({ Low: 0, High: 3 });
    expect(d!.inputs.find((i) => i.name === "when")!.scores).toEqual({ Now: 2, Later: -1 });
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Quiz", html }));
    const formId = page.forms[0]!.formId!;
    const form = await as((tx) => getForm(tx, subAccountId, formId));
    const budget = form!.fields.find((f) => f.label === "Budget")!;
    expect(form!.settings.scoring).toMatchObject({ enabled: true, points: { [budget.id]: { Low: 0, High: 3 } } });
    expect(form!.settings.scoring.outcomes.map((o) => [o.label, o.redirectUrl, o.tags])).toEqual([
      ["Cold", "https://example.com/cold", ["Cold"]],
      ["Hot", "https://example.com/hot", ["hot lead"]],
    ]);
    const mx = { resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }] };
    const hot = await anon((tx) => submitHeadlessForm(tx, formId, { email: "hot@example.com", budget: "High", when: "Now" }, {}, mx));
    expect(hot).toMatchObject({ score: 5 });
    // Changing a score in the HTML updates the form; a bad outcomes list is a warning.
    const saved = await as((tx) => saveHtmlPage(tx, subAccountId, page.id, page.html.replace('data-asr-score="3"', 'data-asr-score="9"').replace("data-asr-outcomes='[", "data-asr-outcomes='{")));
    expect(saved.forms[0]).toMatchObject({ updated: true });
    expect(saved.forms[0]!.warnings[0]).toContain("data-asr-outcomes");
    const after = await as((tx) => getForm(tx, subAccountId, formId));
    expect(after!.settings.scoring.points[budget.id]).toEqual({ Low: 0, High: 9 });
    expect(after!.settings.scoring.outcomes).toHaveLength(2);
  });

  it("takes open-ended outcomes, tags the contact with the outcome and keeps the score; the first HTML saved again reuses its form", async () => {
    const html = `<form data-asr-form="auto" data-asr-form-name="Readiness" data-asr-outcomes='[{"label":"Qualified","min":5},{"label":"Not yet","max":"4"}]'>
      <input name="email" type="email" required>
      <label><input type="radio" name="budget" value="Low" data-asr-score="1"> Low</label>
      <label><input type="radio" name="budget" value="High" data-asr-score="5"> High</label>
    </form>`;
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Readiness", html }));
    expect(page.forms[0]!.warnings).toEqual([]);
    const formId = page.forms[0]!.formId!;
    const form = await as((tx) => getForm(tx, subAccountId, formId));
    expect(form!.settings.scoring.outcomes.map((o) => [o.label, o.min, o.max, o.tags])).toEqual([
      ["Qualified", 5, 100000, ["Qualified"]],
      ["Not yet", -100000, 4, ["Not yet"]],
    ]);
    expect(form!.settings.scoring.scoreFieldKey).toBe("score");

    const mx = { resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }] };
    const res = await anon((tx) => submitHeadlessForm(tx, formId, { email: "ready@example.com", budget: "High" }, {}, mx));
    expect(res).toMatchObject({ score: 5, outcome: "Qualified" });
    const [contact] = await t.admin.select().from(contacts).where(eq(contacts.id, res.contactId!));
    expect(contact!.tags).toContain("Qualified");
    expect(contact!.customFields).toMatchObject({ score: 5 });

    // An outside AI saving the page's first HTML again (data-asr-form="auto") updates the same form.
    const again = await as((tx) => saveHtmlPage(tx, subAccountId, page.id, html));
    expect(again.forms[0]).toMatchObject({ formId, created: false });
    expect(again.html).toContain(`data-asr-form="${formId}"`);
    const named = (await as((tx) => listForms(tx, subAccountId))).filter((f) => f.name === "Readiness");
    expect(named).toHaveLength(1);
  });

  it("never blocks the page: problems come back as warnings", async () => {
    const html = '<form data-asr-form="auto"><input name="question"></form><form data-asr-form="not-an-id"><input name="email"></form><form data-asr-form="00000000-0000-4000-8000-000000000000"><input name="email"></form>';
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Draft", html }));
    expect(page.forms.map((f) => [f.created, f.warnings.length])).toEqual([
      [false, 1],
      [false, 1],
      [false, 1],
    ]);
    expect(page.forms[0]!.warnings[0]).toContain("needs an email or phone input");
    expect(page.html).toBe(html);
  });
});
