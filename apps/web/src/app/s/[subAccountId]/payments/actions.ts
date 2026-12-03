"use server";

import { connectPaymentAccount, createCoupon, createProduct, disconnectPaymentAccount, processRefund, requestRefund, setCouponStatus, setOrderBump, setProductStatus, UserFacingError, zonedTimeToUtc, type ProviderKey } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/payments`;

export async function connectAccountAction(subAccountId: string, provider: ProviderKey, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    const input =
      provider === "razorpay"
        ? { provider, publicKey: formText(form, "publicKey"), secret: formText(form, "secret"), webhookSecret: formText(form, "webhookSecret") || undefined }
        : { provider, secret: formText(form, "secret"), webhookSecret: formText(form, "webhookSecret") || undefined };
    await asUser((tx) => connectPaymentAccount(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input));
    revalidatePath(path(subAccountId));
    return { message: `${provider === "razorpay" ? "Razorpay" : "Stripe"} connected.` };
  });
}

export async function disconnectAccountAction(subAccountId: string, provider: ProviderKey, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => disconnectPaymentAccount(tx, subAccountId, provider));
    revalidatePath(path(subAccountId));
  });
}

export async function createProductAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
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
        courseId: formText(form, "courseId") || null,
        communityId: formText(form, "communityId") || null,
        ...(form.has("saasPlanId") ? { saasPlanId: formText(form, "saasPlanId") || null } : {}),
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

export async function setOrderBumpAction(subAccountId: string, productId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "payments");
    const bumpProductId = formText(form, "bumpProductId") || null;
    await asUser((tx) => setOrderBump(tx, subAccountId, productId, { bumpProductId, headline: formText(form, "headline") || null, description: formText(form, "description") || null }));
    revalidatePath(path(subAccountId));
    return { message: bumpProductId ? "Order bump saved." : "Order bump removed." };
  });
}

export async function createCouponAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "payments");
    const kind = formText(form, "kind") === "fixed" ? "fixed" : "percent";
    const until = formText(form, "expiresOn");
    await asUser((tx) =>
      createCoupon(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        code: formText(form, "code"),
        kind,
        value: Number(formText(form, "value")),
        currency: kind === "fixed" ? (formText(form, "currency") as "INR") : null,
        productIds: form.getAll("productIds").map(String).filter(Boolean),
        maxRedemptions: formText(form, "maxRedemptions") || null,
        // Valid through the end of that day in the account's time zone.
        expiresAt: /^\d{4}-\d{2}-\d{2}$/.test(until) ? new Date(zonedTimeToUtc(until, "23:59", ctx.subAccount.timezone).getTime() + 59_999) : null,
      }),
    );
    revalidatePath(path(subAccountId));
    return { message: "Coupon created." };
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
    revalidatePath(path(subAccountId));
    if (result.status === "failed") throw new UserFacingError(result.error ?? "The refund didn't go through.");
    return { message: "Refund sent. It usually reaches the buyer in 5–7 working days." };
  }, "refundOrder");
}
