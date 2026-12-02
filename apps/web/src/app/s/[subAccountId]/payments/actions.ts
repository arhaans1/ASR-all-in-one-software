"use server";

import { connectPaymentAccount, createProduct, disconnectPaymentAccount, setProductStatus, type ProviderKey } from "@asr/core";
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
