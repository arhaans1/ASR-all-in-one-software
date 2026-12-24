import { randomUUID } from "node:crypto";
import { registerNativeDevice, unregisterNativeDevice } from "@asr/core";
import { cookies } from "next/headers";
import { z } from "zod";
import { nativeApp, NATIVE_DEVICE_COOKIE } from "@/lib/native-app";
import { asRealUser, getImpersonation } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YEAR = 365 * 86_400;
const noStore = { "cache-control": "no-store" };

// APNs tokens are hex, FCM's are longer; app.device_push_register checks them again.
// `calls`: the app rings for calls by itself, and how (NATIVE_CALLS_VERSION); older apps don't send it.
const both = { appVersion: z.string().max(40).nullish(), calls: z.number().int().min(0).max(99).nullish() };
const input = z.discriminatedUnion("platform", [
  z.object({ platform: z.literal("ios"), token: z.string().regex(/^[0-9a-f]{64,400}$/i), voipToken: z.string().regex(/^[0-9a-f]{64,400}$/i).nullish(), ...both }),
  z.object({ platform: z.literal("android"), token: z.string().regex(/^[A-Za-z0-9_:.-]{32,2000}$/), ...both }),
]);

/** Requests from the app's own pages only (the session cookie alone isn't enough). */
function refused(request: Request): Response | null {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  const foreign = site ? site !== "same-origin" : origin !== null && !sameHost(origin, request.headers.get("host"));
  return foreign ? new Response("Forbidden", { status: 403 }) : null;
}
function sameHost(origin: string, host: string | null): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * The phone app's push token (docs/MOBILE-APP.md "Push tokens"): saved for the signed-in person each time the app
 * opens, which also puts its badge back to 0. Not during "log in as": the phone would get that person's notifications.
 */
export async function POST(request: Request) {
  const no = refused(request);
  if (no) return no;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success || (await nativeApp()) !== parsed.data.platform) return Response.json({ error: "Not a push token from the app." }, { status: 400, headers: noStore });
  if (await getImpersonation()) return Response.json({ error: "Not while viewing as someone else." }, { status: 403, headers: noStore });
  const jar = await cookies();
  const known = jar.get(NATIVE_DEVICE_COOKIE)?.value;
  const deviceId = known && UUID.test(known) ? known : randomUUID();
  const d = parsed.data;
  await asRealUser((tx) => registerNativeDevice(tx, { platform: d.platform, token: d.token, deviceId, appVersion: d.appVersion, voipToken: d.platform === "ios" ? d.voipToken : null, callVersion: d.calls }));
  jar.set(NATIVE_DEVICE_COOKIE, deviceId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: YEAR });
  return Response.json({ ok: true }, { headers: noStore });
}

/** Notifications off on this phone (signing out does the same: forgetNativeDevice). */
export async function DELETE(request: Request) {
  const no = refused(request);
  if (no) return no;
  const device = (await cookies()).get(NATIVE_DEVICE_COOKIE)?.value;
  if (device) await asRealUser((tx) => unregisterNativeDevice(tx, device));
  return Response.json({ ok: true }, { headers: noStore });
}
