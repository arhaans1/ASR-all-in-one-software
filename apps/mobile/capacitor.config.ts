import type { CapacitorConfig } from "@capacitor/cli";

/**
 * ASR CRM's phone app (docs/MOBILE-APP.md): a thin native shell around the live web app. Every screen comes from
 * `server.url`; the app adds push notifications, the splash screen, the status bar and opening a tapped notification's
 * screen. `www/` holds only the offline screen.
 *
 * The user agent suffix is how the server knows it's in the app (apps/web/src/lib/native-app.ts): keep "ASRCRMApp/<platform>".
 */
// For trying a preview deploy or a local server: CAP_SERVER_URL=https://… pnpm --filter @asr/mobile sync. Never for a store build.
const url = process.env.CAP_SERVER_URL?.trim() || "https://crm.asrmediapro.com";

const config: CapacitorConfig = {
  appId: "com.asrmediapro.crm",
  appName: "ASR CRM",
  webDir: "www",
  backgroundColor: "#f7f7f8",
  server: {
    url,
    cleartext: false,
    errorPath: "offline.html",
  },
  ios: { appendUserAgent: "ASRCRMApp/ios" },
  android: { appendUserAgent: "ASRCRMApp/android", allowMixedContent: false },
  plugins: {
    // While the app is open the web app shows its own notice (native-bridge.tsx), so the system banner stays away.
    PushNotifications: { presentationOptions: [] },
    SplashScreen: { launchAutoHide: true, launchShowDuration: 1500, launchFadeOutDuration: 200, backgroundColor: "#111111", showSpinner: false, androidScaleType: "CENTER_CROP" },
    // Android: gives the page the real size of the phone's bars as --safe-area-inset-* (globals.css reads them), because
    // env(safe-area-inset-*) can be 0 in a WebView. Capacitor 8's default, written down because the bottom tabs need it.
    SystemBars: { insetsHandling: "css" },
    StatusBar: { overlaysWebView: false, style: "DEFAULT" },
  },
};

export default config;
