import { forms, withAnon, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addFunnelStep, createAgency, createHtmlPage, createSubAccount, getForm, getFunnel, instantiateFunnelTemplate, submitHeadlessForm, syncFunnelFormRedirects } from "../src";

process.env.APP_URL = "https://crm.example.test";
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Grow Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("forms on custom pages in a funnel", () => {
  it("go on to the funnel's next step with the contact link, unless someone chose another page", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { id: funnelId } = await as((tx) => instantiateFunnelTemplate(tx, scope, { type: "blank", name: "Apply funnel" }));
    const apply = await as((tx) =>
      createHtmlPage(tx, scope, { title: "Apply", slug: "apply", html: '<form data-asr-form="auto" data-asr-form-name="Application"><input name="name"><input name="email" type="email" required><button>Apply</button></form>' }),
    );
    const formId = apply.forms[0]!.formId!;
    const book = await as((tx) => createHtmlPage(tx, scope, { title: "Book a call", slug: "book-call", html: "<h1>Pick a time</h1>" }));
    const first = await as((tx) => addFunnelStep(tx, scope, funnelId, { kind: "existing_page", pageId: apply.id, name: "Apply", afterStepId: null }));
    await as((tx) => addFunnelStep(tx, scope, funnelId, { kind: "existing_page", pageId: book.id, name: "Book", afterStepId: first.id }));
    const steps = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!.steps;
    expect(steps.findIndex((s) => s.pageId === book.id)).toBe(steps.findIndex((s) => s.pageId === apply.id) + 1);

    const next = `https://crm.example.test/p/${subAccountId}/book-call`;
    expect((await as((tx) => getForm(tx, subAccountId, formId)))!.settings.redirectUrl).toBe(next);

    const mx = { resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }] };
    const res = await anon((tx) => submitHeadlessForm(tx, formId, { name: "Kavya Rao", email: "kavya@example.com" }, {}, mx));
    expect(res.redirectUrl).toMatch(new RegExp(`^${next}\\?asr_c=`));

    // A page someone chose stays.
    await t.admin.update(forms).set({ settings: sql`${forms.settings} || '{"redirectUrl":"https://other.example/thanks"}'::jsonb` }).where(eq(forms.id, formId));
    await as((tx) => syncFunnelFormRedirects(tx, subAccountId, funnelId));
    expect((await as((tx) => getForm(tx, subAccountId, formId)))!.settings.redirectUrl).toBe("https://other.example/thanks");
  });
});
