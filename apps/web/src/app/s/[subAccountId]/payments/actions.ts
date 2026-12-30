"use server";

import {
  connectPaymentAccount,
  saveStripePublishableKey,
  createCoupon,
  createProduct,
  disconnectPaymentAccount,
  PAYMENT_PROVIDERS,
  processPlanChange,
  processRefund,
  processSubscriptionCancel,
  processSubscriptionPause,
  requestCreditNote,
  requestInvoice,
  requestPlanChange,
  setProductAccess,
  requestRefund,
  requestSubscriptionCancel,
  requestSubscriptionPause,
  setCouponStatus,
  setOrderBump,
  setProductOffers,
  setProductGst,
  setProductSalesRole,
  setPaymentOptions,
  setProductQuantity,
  setProductStock,
  setProductPlanGroup,
  setProductStatus,
  duplicateProduct,
  updateProductDetails,
  updateCoupon,
  UserFacingError,
  zonedTimeToUtc,
  type ProviderKey,
} from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/payments`;

/** Gateways are the account's settings (settings.edit), also when someone can manage payments; the database checks it too. */
async function gatewayAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "payments");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("settings.edit")) throw new UserFacingError("Only people who can change the account's settings can connect or disconnect payment gateways.");
  return ctx;
}

export async function connectAccountAction(subAccountId: string, provider: ProviderKey, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await gatewayAdmin(subAccountId);
    const secret = formText(form, "secret");
    const webhookSecret = formText(form, "webhookSecret") || undefined;
    const mode = formText(form, "mode") as "test" | "live";
    // Only the publishable key was filled in: added to the connected Stripe account, its secret key stays.
    if (provider === "stripe" && !secret && formText(form, "publicKey")) {
      await asUser((tx) => saveStripePublishableKey(tx, subAccountId, formText(form, "publicKey")));
      revalidatePath(`${path(subAccountId)}/gateways`);
      return { message: "Publishable key saved." };
    }
    const input =
      provider === "razorpay"
        ? { provider, publicKey: formText(form, "publicKey"), secret, webhookSecret }
        : provider === "stripe"
          ? { provider, publicKey: formText(form, "publicKey"), secret, webhookSecret }
          : provider === "instamojo"
            ? { provider, mode, publicKey: formText(form, "publicKey"), secret, webhookSecret: webhookSecret ?? "" }
            : provider === "paypal"
              ? { provider, mode, publicKey: formText(form, "publicKey"), secret, webhookSecret }
              : { provider, mode, publicKey: formText(form, "publicKey"), secret };
    const webhookUrl = `${await requestOrigin()}/api/payments/webhook/${provider}/${subAccountId}`;
    const saved = await asUser((tx) => connectPaymentAccount(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input, undefined, { webhookUrl }));
    revalidatePath(path(subAccountId));
    revalidatePath(`${path(subAccountId)}/gateways`);
    if (provider === "paypal" && saved.webhookMissing) return { message: "PayPal connected. One-time payments work. PayPal's webhook couldn't be added: subscriptions need it (see Manage)." };
    return { message: `${PAYMENT_PROVIDERS[provider] ?? provider} connected.` };
  });
}

export async function disconnectAccountAction(subAccountId: string, provider: ProviderKey, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await gatewayAdmin(subAccountId);
    await asUser((tx) => disconnectPaymentAccount(tx, subAccountId, provider));
    revalidatePath(path(subAccountId));
    revalidatePath(`${path(subAccountId)}/gateways`);
  });
}

export async function createProductAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    const billing = (["subscription", "instalments"] as const).find((b) => b === formText(form, "billing")) ?? "one_time";
    const recurring = billing !== "one_time";
    await asUser((tx) =>
      createProduct(tx, { agencyId: ctx.agency.id, subAccountId }, {
        name: formText(form, "name"),
        description: formText(form, "description") || null,
        price: Number(formText(form, "price")),
        currency: formText(form, "currency") as "INR",
        provider: formText(form, "provider") as ProviderKey,
        tags: formText(form, "tags").split(",").map((t) => t.trim()).filter(Boolean),
        successMessage: formText(form, "successMessage") || null,
        redirectUrl: formText(form, "redirectUrl") || null,
        failedUrl: formText(form, "failedUrl") || null,
        courseId: formText(form, "courseId") || null,
        communityId: formText(form, "communityId") || null,
        ...(form.has("saasPlanId") ? { saasPlanId: formText(form, "saasPlanId") || null } : {}),
        billing,
        stockLimit: formText(form, "stockLimit") || null,
        showStockLeft: form.get("showStockLeft") === "on",
        ...gstFromForm(form),
        ...(recurring
          ? {
              billingInterval: formText(form, "billingInterval") as "month",
              billingIntervalCount: formText(form, "billingIntervalCount") || 1,
              instalmentCount: billing === "instalments" ? formText(form, "instalmentCount") || null : null,
              trialDays: billing === "subscription" ? formText(form, "trialDays") || null : null,
              planGroup: billing === "subscription" ? formText(form, "planGroup") || null : null,
              endRevokesAccess: form.get("endRevokesAccess") === "on",
            }
          : {}),
      }),
    );
    revalidatePath(path(subAccountId));
  });
}

export async function setProductStatusAction(subAccountId: string, productId: string, status: "active" | "archived", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => setProductStatus(tx, subAccountId, productId, status));
    revalidatePath(path(subAccountId));
  });
}

/** "Edit details": name, description, price, currency, gateway, buyer tags and what happens after paying. */
export async function updateProductDetailsAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) =>
      updateProductDetails(tx, subAccountId, productId, {
        name: formText(form, "name"),
        description: formText(form, "description") || null,
        price: Number(formText(form, "price")),
        currency: formText(form, "currency") as "INR",
        provider: formText(form, "provider") as ProviderKey,
        tags: formText(form, "tags").split(",").map((t) => t.trim()).filter(Boolean),
        successMessage: formText(form, "successMessage") || null,
        redirectUrl: formText(form, "redirectUrl") || null,
        failedUrl: formText(form, "failedUrl") || null,
      }),
    );
    revalidatePath(path(subAccountId));
    return { message: "Saved." };
  });
}

/** "Duplicate" (docs/DUPLICATE.md): a copy of the product, listed with the others. */
export async function duplicateProductAction(subAccountId: string, productId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    const copy = await asUser((tx) => duplicateProduct(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, productId));
    revalidatePath(path(subAccountId));
    return { message: `Added "${copy.name}".` };
  });
}

export async function setOrderBumpAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    const bumpProductId = formText(form, "bumpProductId") || null;
    await asUser((tx) => setOrderBump(tx, subAccountId, productId, { bumpProductId, headline: formText(form, "headline") || null, description: formText(form, "description") || null }));
    revalidatePath(path(subAccountId));
    return { message: bumpProductId ? "Order bump saved." : "Order bump removed." };
  });
}

export async function setProductOffersAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    const upsellProductId = formText(form, "upsellProductId") || null;
    await asUser((tx) =>
      setProductOffers(tx, subAccountId, productId, {
        upsellProductId,
        upsellHeadline: formText(form, "upsellHeadline") || null,
        upsellDescription: formText(form, "upsellDescription") || null,
        downsellProductId: formText(form, "downsellProductId") || null,
        downsellHeadline: formText(form, "downsellHeadline") || null,
        downsellDescription: formText(form, "downsellDescription") || null,
      }),
    );
    revalidatePath(path(subAccountId));
    return { message: upsellProductId ? "Upsell saved." : "Upsell and downsell removed." };
  });
}

/** A coupon from its form (New coupon and Edit): dates are whole days in the account's time zone. */
function couponFromForm(form: FormData, timeZone: string) {
  const kind = formText(form, "kind") === "fixed" ? "fixed" : "percent";
  const from = formText(form, "startsOn");
  const until = formText(form, "expiresOn");
  const day = /^\d{4}-\d{2}-\d{2}$/;
  return {
    code: formText(form, "code"),
    kind,
    value: Number(formText(form, "value")),
    currency: kind === "fixed" ? (formText(form, "currency") as "INR") : null,
    productIds: form.getAll("productIds").map(String).filter(Boolean),
    maxRedemptions: formText(form, "maxRedemptions") || null,
    // Works from the start of that day, through the end of the last day.
    startsAt: day.test(from) ? zonedTimeToUtc(from, "00:00", timeZone) : null,
    expiresAt: day.test(until) ? new Date(zonedTimeToUtc(until, "23:59", timeZone).getTime() + 59_999) : null,
    oncePerCustomer: form.get("oncePerCustomer") === "on",
  } as const;
}

export async function createCouponAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    await asUser((tx) => createCoupon(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, couponFromForm(form, ctx.subAccount.timezone)));
    revalidatePath(path(subAccountId));
    return { message: "Coupon created." };
  });
}

/** Edit a coupon: paid orders keep their discount; new checkouts use the new terms. */
export async function updateCouponAction(subAccountId: string, couponId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    await asUser((tx) => updateCoupon(tx, subAccountId, couponId, couponFromForm(form, ctx.subAccount.timezone)));
    revalidatePath(path(subAccountId));
    return { message: "Coupon saved." };
  });
}

export async function setCouponStatusAction(subAccountId: string, couponId: string, status: "active" | "archived", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => setCouponStatus(tx, subAccountId, couponId, status));
    revalidatePath(path(subAccountId));
  });
}

export async function refundOrderAction(subAccountId: string, orderId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    // The request goes through row-level security (payments.refund); the server then sends it.
    const refundId = await asUser((tx) =>
      requestRefund(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, orderId, {
        amount: formText(form, "amount") || undefined,
        reason: formText(form, "reason") || undefined,
        revokeAccess: form.get("revokeAccess") === "on",
      }),
    );
    const result = await processRefund(<T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn), refundId);
    // Products, Transactions and the order's own page.
    revalidatePath(path(subAccountId), "layout");
    if (result.status === "failed") throw new UserFacingError(result.error ?? "The refund didn't go through.");
    return { message: "Refund sent. It usually reaches the buyer in 5–7 working days." };
  }, "refundOrder");
}

export async function cancelSubscriptionAction(subAccountId: string, subscriptionId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    const atPeriodEnd = formText(form, "when") !== "now";
    // The request checks payments.manage in the database; the server then sends it with the client's keys.
    const asked = await asUser((tx) => requestSubscriptionCancel(tx, subscriptionId, atPeriodEnd));
    if (asked === "requested") {
      const result = await processSubscriptionCancel(<T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn), subscriptionId);
      revalidatePath(path(subAccountId));
      if (result.status === "failed") throw new UserFacingError(result.error ?? "The cancellation didn't go through.");
      return { message: result.status === "period_end" ? "Cancelled. It ends at the end of the paid period." : "Subscription cancelled." };
    }
    revalidatePath(path(subAccountId));
    return { message: "Subscription cancelled." };
  }, "cancelSubscription");
}

/** Pauses or resumes a buyer's subscription (docs/PAYMENTS.md "Pausing"): checked in the database, sent with the client's keys. */
export async function pauseSubscriptionAction(subAccountId: string, subscriptionId: string, pause: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => requestSubscriptionPause(tx, subscriptionId, pause));
    const result = await processSubscriptionPause(<T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn), subscriptionId);
    revalidatePath(path(subAccountId));
    if (result.status === "failed") throw new UserFacingError(result.error ?? (pause ? "The pause didn't go through." : "The resume didn't go through."));
    return { message: pause ? "Subscription paused. No payments until you resume it." : "Subscription resumed." };
  }, "pauseSubscription");
}

export async function changePlanAction(subAccountId: string, subscriptionId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    // The request checks payments.manage in the database; the server then sends it with the client's keys.
    await asUser((tx) => requestPlanChange(tx, subscriptionId, formText(form, "productId")));
    const result = await processPlanChange(<T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn), subscriptionId);
    revalidatePath(path(subAccountId));
    if (result.status === "failed") throw new UserFacingError(result.error ?? "The plan change didn't go through.");
    return { message: result.status === "changed" ? "Plan changed. The provider charges the difference." : "Done. The new plan starts at the next renewal." };
  }, "changePlan");
}

export async function setPlanGroupAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => setProductPlanGroup(tx, subAccountId, productId, formText(form, "planGroup")));
    revalidatePath(path(subAccountId));
  }, "setPlanGroup");
}

export async function setProductAccessAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => setProductAccess(tx, subAccountId, productId, { courseId: formText(form, "courseId"), communityId: formText(form, "communityId") }));
    revalidatePath(path(subAccountId));
  }, "setProductAccess");
}

export async function setProductSalesRoleAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => setProductSalesRole(tx, subAccountId, productId, formText(form, "salesRole") || null));
    revalidatePath(path(subAccountId));
    return { message: "Saved." };
  });
}

export async function setProductStockAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser(async (tx) => {
      await setProductStock(tx, subAccountId, productId, { stockLimit: formText(form, "stockLimit"), showStockLeft: form.get("showStockLeft") === "on" });
      if (form.has("quantityMax")) await setProductQuantity(tx, subAccountId, productId, formText(form, "quantityMax"));
    });
    revalidatePath(path(subAccountId));
    return { message: "Saved." };
  });
}

export async function setPaymentOptionsAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    const options = [1, 2, 3]
      .map((n) => ({ productId: formText(form, `option${n}`), label: formText(form, `label${n}`) }))
      .filter((o) => o.productId);
    const raw = options.length ? { label: formText(form, "label"), options } : null;
    await asUser((tx) => setPaymentOptions(tx, subAccountId, productId, raw));
    revalidatePath(path(subAccountId));
    return { message: options.length ? "Payment options saved." : "Payment options removed." };
  });
}

function gstFromForm(form: FormData) {
  const on = form.get("gstApplicable") === "on";
  return { gstApplicable: on, gstInclusive: !on || formText(form, "gstInclusive") !== "exclusive", hsnSac: on ? formText(form, "hsnSac") || null : null };
}

export async function setProductGstAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => setProductGst(tx, subAccountId, productId, gstFromForm(form)));
    revalidatePath(path(subAccountId));
    return { message: "GST settings saved." };
  });
}

export async function issueCreditNoteAction(subAccountId: string, refundId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => requestCreditNote(tx, refundId));
    // Products, Transactions and the order's own page.
    revalidatePath(path(subAccountId), "layout");
    return { message: "Credit note issued." };
  });
}

export async function issueInvoiceAction(subAccountId: string, orderId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => requestInvoice(tx, orderId));
    // Products, Transactions and the order's own page.
    revalidatePath(path(subAccountId), "layout");
    return { message: "Invoice issued." };
  });
}
