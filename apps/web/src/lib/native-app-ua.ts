/**
 * Whether a page is open inside the ASR CRM phone app (docs/MOBILE-APP.md), from its user agent: the app adds
 * "ASRCRMApp/ios" or "ASRCRMApp/android" (apps/mobile/capacitor.config.ts). Safe in the browser and on the server.
 */
export type NativePlatform = "ios" | "android";

export function nativePlatformOf(userAgent: string | null | undefined): NativePlatform | null {
  return (/(?:^|\s)ASRCRMApp\/(ios|android)(?=$|[\s/;])/.exec(userAgent ?? "")?.[1] as NativePlatform | undefined) ?? null;
}

/** Only a path in this app may be opened from a notification: "//host" or "/\host" would leave it. */
export function appPath(url: unknown): string | null {
  return typeof url === "string" && url.length <= 1000 && /^\/(?![/\\])/.test(url) ? url : null;
}
