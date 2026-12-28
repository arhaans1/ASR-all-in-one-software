import { playStoreUrl } from "@asr/core/app-stores";

export { IOS_APP_STORE_URL } from "@asr/core/app-stores";

/**
 * The Android app's Google Play page. Null until NEXT_PUBLIC_ANDROID_PLAY_STORE_URL is set (then redeploy: it's built
 * in), and "Install app" shows Android as "Coming soon".
 */
export const ANDROID_PLAY_STORE_URL = playStoreUrl(process.env.NEXT_PUBLIC_ANDROID_PLAY_STORE_URL);
