import { forms, products, workflows, withUser, type UserTx } from "@asr/db";
import { eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { BUILTIN_FUNNEL_TYPES, createAgency, createSubAccount, FUNNEL_KINDS, getFunnel, instantiateFunnelTemplate } from "../src";

// Paid long-form call booking (docs/FUNNELS.md "Paid long-form call booking"): what the builder template makes.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("paid long-form call booking", () => {
  it("is a built-in funnel type whose builder type is its own template", () => {
    expect(FUNNEL_KINDS.paid_long_form_call.label).toBe("Paid long-form call booking");
    expect(BUILTIN_FUNNEL_TYPES.find((x) => x.key === "paid_long_form_call")).toMatchObject({ name: "Paid long-form call booking", projectName: "Paid Long-form Call Booking Funnel", builderType: "paid_long_form_call" });
  });

  it("makes the sales letter, application with DQ, a checkout before the call, the booking page and the thank-you page", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, { agencyId, subAccountId, userId: owner }, { type: "paid_long_form_call", name: "Strategy call", settings: {} }));
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    expect(f.type).toBe("paid_long_form_call");
    expect(f.steps.map((s) => [s.key, s.kind])).toEqual([
      ["sales", "page"],
      ["checkout", "checkout"],
      ["booking", "page"],
      ["not_a_fit", "page"],
      ["confirmation", "page"],
    ]);
    const slug = (key: string) => f.steps.find((s) => s.key === key)!.slug;
    // Its own product (₹499 by default, archived until published): after paying, buyers go to the booking page.
    const [p] = await t.admin.select().from(products).where(eq(products.id, f.assets.productId!));
    expect(p).toMatchObject({ amount: 49900, currency: "INR", status: "archived", redirectUrl: `https://crm.example.test/p/${subAccountId}/${slug("booking")}` });
    expect(f.settings.offerLink).toBe(`https://crm.example.test/pay/${p!.id}`);
    // The application goes on to the checkout; people who aren't a fit go to the Not a fit page.
    const [form] = await t.admin.select().from(forms).where(eq(forms.id, f.assets.forms!.application!));
    const s = form!.settings as { redirectUrl: string; saveFirstStep?: boolean; disqualify: { redirectUrl: string } };
    expect(s.redirectUrl).toBe(f.settings.offerLink);
    expect(s.disqualify.redirectUrl).toBe(`https://crm.example.test/p/${subAccountId}/${slug("not_a_fit")}`);
    // Automations: started, applied (payment reminders), paid (book your call), booked, no-show, call done.
    const wf = await t.admin.select({ name: workflows.name, trigger: workflows.trigger }).from(workflows).where(inArray(workflows.id, Object.values(f.assets.workflows ?? {})));
    expect(wf.map((w) => (w.trigger as { type: string }).type).sort()).toEqual(["appointment_booked", "appointment_completed", "appointment_no_show", "form_started", "form_submitted", "order_paid"].sort());
    expect(wf.find((w) => (w.trigger as { type: string }).type === "order_paid")!.trigger).toMatchObject({ productId: p!.id });
    expect(f.checklist.map((c) => c.key)).toEqual(expect.arrayContaining(["razorpay", "product", "calendar", "disqualify"]));
  });
});
