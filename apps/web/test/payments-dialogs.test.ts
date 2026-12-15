import { formatMoney, PAYMENT_PROVIDERS, SALES_ROLES } from "@asr/core";
import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// A closed dialog shows only its button, so FormDialog is replaced by one that shows everything it was given: its
// title, description, submit label and form. How it opens is left out: the dialogs used to have a button each on the
// row and now open from the row's Settings menu (`trigger={null}`, `open`, `onOpenChange`).
vi.mock("@/components/form-dialog", () => ({
  FormDialog: ({ children, action, trigger: _t, triggerVariant: _v, open: _o, onOpenChange: _c, ...props }: { children: ReactNode; action: { tag: string } } & Record<string, unknown>) =>
    createElement("section", { "data-props": JSON.stringify(props), "data-action": action.tag }, children),
}));
/** Only the dialogs, in order (not the row's buttons or menu around them). */
const dialogsOf = (out: string) => (out.match(/<section data-props="[^"]*" data-action="[^"]*">.*?<\/section>/gs) ?? []).join("");

const { LegacyProductDialogs, LegacyRefundDialog } = await import("./payments-dialogs-legacy");
const { ProductDialogs, RefundDialog } = await import("../src/app/s/[subAccountId]/payments/row-dialogs");

// The Payments page's per-row dialogs moved from page.tsx into row-dialogs.tsx (client components given compact data).
// For products of every kind (one-time, subscription, instalments, archived, other currency and provider, offers set
// to an archived product, empty fields) and refundable orders, the dialogs must contain exactly what they did.

const base = {
  billing: "one_time", currency: "INR", provider: "razorpay", status: "active", billingInterval: null, billingIntervalCount: null, instalmentCount: null,
  bumpProductId: null, bumpHeadline: null, bumpDescription: null, upsellProductId: null, upsellHeadline: null, upsellDescription: null,
  downsellProductId: null, downsellHeadline: null, downsellDescription: null, courseId: null, communityId: null,
  gstApplicable: false, gstInclusive: false, hsnSac: null, salesRole: null, planGroup: null,
};
const items = [
  { ...base, id: "p1", name: "Whitening", amount: 499900, bumpProductId: "p3", bumpHeadline: "Add it", bumpDescription: "Two lines", upsellProductId: "p2", upsellHeadline: "VIP", downsellProductId: "p6", courseId: "c1", communityId: "m2", gstApplicable: true, gstInclusive: true, hsnSac: "9983", salesRole: "l1" },
  { ...base, id: "p2", name: "VIP recordings", amount: 99900, upsellDescription: "Why", downsellHeadline: "Replay", downsellDescription: "Cheaper" },
  { ...base, id: "p3", name: "Workbook <b>&</b> \"notes\"", amount: 19900 },
  { ...base, id: "p4", name: "Membership", amount: 29900, billing: "subscription", billingInterval: "month", billingIntervalCount: 1, planGroup: "Membership", gstApplicable: true, salesRole: "subscription" },
  { ...base, id: "p5", name: "Course in parts", amount: 300000, billing: "instalments", instalmentCount: 3, communityId: "m1" },
  { ...base, id: "p6", name: "Old replay", amount: 29900, status: "archived" },
  { ...base, id: "p7", name: "Stripe ebook", amount: 1500, currency: "USD", provider: "stripe" },
  { ...base, id: "p8", name: "Stripe bonus", amount: 500, currency: "USD", provider: "stripe", bumpProductId: "p7" },
  { ...base, id: "p9", name: "Rupee on Stripe", amount: 99900, provider: "stripe" },
];
const courseList = [{ id: "c1", title: "Smile course" }, { id: "c2", title: "Second course" }];
const communityList = [
  { id: "m1", name: "Clinic", kind: "general", courseTitle: null },
  { id: "m2", name: "Smile group", kind: "course", courseTitle: "Smile course" },
  { id: "m3", name: "VIP", kind: "group", courseTitle: null },
];
const communityLabel = (c: (typeof communityList)[number]) => (c.kind === "general" ? `${c.name} (main community)` : c.courseTitle ? `${c.name} (comes with "${c.courseTitle}")` : c.name);
const fakeAction = (tag: string) => Object.assign(async () => ({ ok: true }), { tag });
const actionsFor = (id: string) => ({
  bump: fakeAction(`bump:${id}`), offers: fakeAction(`offers:${id}`), access: fakeAction(`access:${id}`),
  gst: fakeAction(`gst:${id}`), salesRole: fakeAction(`role:${id}`), planGroup: fakeAction(`group:${id}`), stock: fakeAction(`stock:${id}`),
  options: fakeAction(`options:${id}`), details: fakeAction(`details:${id}`),
});
const details = { gateways: (["razorpay", "stripe", "payu", "cashfree", "instamojo"] as const).map((k) => ({ key: k, label: PAYMENT_PROVIDERS[k], connected: k === "razorpay" })), currencies: ["INR", "USD"] };
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const LATER = ["stock", "options", "details"];
const laterDialog = (tag: string, id: string) => new RegExp(`<section data-props="[^"]*" data-action="${tag}:${id}">.*?</section>`, "s");
const withoutLater = (out: string, id: string) => LATER.reduce((s, t) => s.replace(laterDialog(t, id), ""), out);

// As the page builds them (page.tsx).
const choices = (list: typeof items) => list.map((p) => ({ id: p.id, name: p.name, money: formatMoney(p.amount, p.currency), billing: p.billing, currency: p.currency, provider: p.provider, status: p.status }));
const rowOf = (p: (typeof items)[number], list: typeof items) => {
  const c = choices(list).find((x) => x.id === p.id)!;
  const { bumpProductId, bumpHeadline, bumpDescription, upsellProductId, upsellHeadline, upsellDescription, downsellProductId, downsellHeadline, downsellDescription, courseId, communityId, gstApplicable, gstInclusive, hsnSac, salesRole, planGroup } = p;
  return { ...c, bumpProductId, bumpHeadline, bumpDescription, upsellProductId, upsellHeadline, upsellDescription, downsellProductId, downsellHeadline, downsellDescription, courseId, communityId, gstApplicable, gstInclusive, hsnSac, salesRole, planGroup, stockLimit: null, showStockLeft: false, stockSold: null, quantityMax: null, paymentOptions: null, price: p.amount / 100, description: null, tags: [], successMessage: null, redirectUrl: null, sales: 0 };
};

describe("Payments page per-row dialogs (row-dialogs.tsx)", () => {
  for (const [label, courses, communities, tax] of [
    ["with courses and communities, GST registered", courseList, communityList, { complete: true, gstRate: 18 }],
    ["without courses or communities, GST not set up", [], [], { complete: false, gstRate: 18 }],
    ["with only communities", [], communityList, { complete: true, gstRate: 5 }],
  ] as const) {
    it(`each product's dialogs are the same, ${label}`, () => {
      for (const p of items) {
        const a = actionsFor(p.id);
        const before = html(createElement(LegacyProductDialogs, { p, items, courseList: courses, communityList: communities, communityLabel, profileHref: "/s/x/profile", tax, a }));
        const after = html(
          createElement(ProductDialogs, {
            p: rowOf(p, items),
            products: choices(items),
            courses: courses.map((c) => ({ id: c.id, title: c.title })),
            communities: communities.map((c) => ({ id: c.id, label: communityLabel(c) })),
            salesRoles: Object.entries(SALES_ROLES),
            gst: { profileHref: "/s/x/profile", registered: tax.complete, rate: tax.gstRate },
            details,
            actions: a,
          }),
        );
        // The dialogs that came later (Stock, options, Edit details) are checked on their own; everything else must be as before.
        let rest = after;
        for (const later of LATER) {
          const re = laterDialog(later, p.id);
          expect(after).toMatch(re);
          rest = rest.replace(re, "");
        }
        expect(dialogsOf(rest), p.name).toBe(dialogsOf(before));
        expect(after).toContain(`data-action="gst:${p.id}"`);
        expect(after).toContain(`aria-label="Settings for ${p.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}"`);
      }
    });
  }

  it("lists the same offers (and keeps an archived one that is already chosen)", () => {
    const one = withoutLater(html(createElement(Fragment, null, createElement(ProductDialogs, { p: rowOf(items[0]!, items), products: choices(items), courses: [], communities: [], salesRoles: [], gst: { profileHref: "", registered: true, rate: 18 }, details, actions: actionsFor("p1") }))), "p1");
    expect(one).toContain(`value="p6"`); // archived, but p1's downsell
    expect(one).not.toContain(`value="p7"`); // another currency and provider
    expect(one).not.toContain(`value="p9"`); // another provider
    expect(one).not.toContain(`value="p4"`); // a subscription
  });

  it("Edit details starts from the product and offers its allowed gateways", () => {
    const render = (p: (typeof items)[number]) =>
      html(createElement(ProductDialogs, { p: { ...rowOf(p, items), description: "Two lines", tags: ["vip", "smile"], successMessage: "Thanks!", redirectUrl: null }, products: choices(items), courses: [], communities: [], salesRoles: [], gst: { profileHref: "", registered: true, rate: 18 }, details, actions: actionsFor(p.id) }));
    const one = render(items[0]!).match(laterDialog("details", "p1"))![0];
    expect(one).toContain(`value="Whitening"`);
    expect(one).toContain(`value="4999"`);
    expect(one).toContain(`value="vip, smile"`);
    expect(one).toContain("Two lines");
    expect(one).toContain(`value="Thanks!"`);
    // Razorpay (connected) and Stripe (connect later); PayU, Cashfree and Instamojo aren't connected.
    expect(one).toContain(`value="razorpay"`);
    expect(one).toContain(`value="stripe"`);
    expect(one).not.toContain(`value="payu"`);
    // A subscription stays on Razorpay or Stripe, and says running ones keep their price.
    const sub = render(items[3]!).match(laterDialog("details", "p4"))![0];
    expect(sub).toContain("Price (each charge)");
    expect(sub).toContain("keep charging what they started with");
    expect(sub).not.toContain(`value="payu"`);
  });

  it("each refund dialog is the same", () => {
    const orders = [
      { id: "o1", customer: { name: "Asha", email: "asha@example.com" }, provider: "razorpay", amount: 499900, refundedAmount: 0, currency: "INR" },
      { id: "o2", customer: { name: "", email: "b@example.com" }, provider: "stripe", amount: 1999, refundedAmount: 500, currency: "USD" },
      { id: "o3", customer: { name: "", email: "" }, provider: "razorpay", amount: 100050, refundedAmount: 33, currency: "INR" },
      { id: "o4", customer: { name: null, email: null }, provider: "paypal", amount: 1000, refundedAmount: 999, currency: "EUR" },
    ];
    for (const o of orders) {
      const action = fakeAction(`refund:${o.id}`);
      const before = html(createElement(LegacyRefundDialog, { o, action }));
      const after = html(
        createElement(RefundDialog, {
          who: o.customer.name || o.customer.email || "this order",
          provider: PAYMENT_PROVIDERS[o.provider as "razorpay"] ?? o.provider,
          left: o.amount - o.refundedAmount,
          leftMoney: formatMoney(o.amount - o.refundedAmount, o.currency),
          action,
        }),
      );
      expect(after, o.id).toBe(before);
    }
  });
});
