import "server-only";
import { markNativeCallDone, unregisterNativeDevice, UserFacingError } from "@asr/core";
import type { UserTx } from "@asr/db";
import { cookies, headers } from "next/headers";
import { nativePlatformOf, type NativePlatform } from "./native-app-ua";
import { asRealUser } from "./session";

/** This install of the phone app: a random id (httpOnly), so a new push token replaces the phone's old one. */
export const NATIVE_DEVICE_COOKIE = "asr_app_device";

/** The phone app this request comes from, or null in a browser. */
export async function nativeApp(): Promise<NativePlatform | null> {
  return nativePlatformOf((await headers()).get("user-agent"));
}

/**
 * Inside the iPhone app, ASR's own plans can't be sold or linked to outside Apple's in-app purchase (App Review
 * Guideline 3.1.1): the pages leave out prices, upgrade and pay buttons, and say nothing about where else to pay.
 * Everything a business sells to its own customers (products, funnels, payment gateways) is untouched.
 */
export async function hidePlanPurchases(): Promise<boolean> {
  return (await nativeApp()) === "ios";
}

export const PLANS_NOT_IN_APP = "Plans can't be changed in this app.";

/** For the actions behind those buttons, in case one is called anyway. */
export async function assertPlanPurchasesAllowed(): Promise<void> {
  if (await hidePlanPurchases()) throw new UserFacingError(PLANS_NOT_IN_APP);
}

/** Before answering or declining a call: if that's done on a phone with the app, it needs no "stop ringing" push. */
export async function nativeCallDone(): Promise<(tx: UserTx, callId: string) => Promise<void>> {
  const device = (await nativeApp()) ? (await cookies()).get(NATIVE_DEVICE_COOKIE)?.value : undefined;
  return async (tx, callId) => {
    if (device) await markNativeCallDone(tx, device, callId);
  };
}

/** Before signing out in the app: this phone stops getting the person's notifications. Never throws. */
export async function forgetNativeDevice(): Promise<void> {
  const device = (await cookies()).get(NATIVE_DEVICE_COOKIE)?.value;
  if (!device) return;
  // Also when the session has already ended ("redirect to /login" is thrown then): nothing more to do here.
  await asRealUser((tx) => unregisterNativeDevice(tx, device)).catch(() => undefined);
}
