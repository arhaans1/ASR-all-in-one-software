/** Ports and settings shared by the end-to-end servers and tests. */
export const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3100);
export const AUTH_PORT = Number(process.env.E2E_AUTH_PORT ?? 54321);
export const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4010);
/** The same build with Cloudflare R2 and Google Drive imports set up (docs/R2.md, docs/DRIVE-IMPORT.md); the main app keeps files in Supabase Storage. */
export const R2_APP_PORT = Number(process.env.E2E_R2_APP_PORT ?? 3110);
export const R2_PORT = Number(process.env.E2E_R2_PORT ?? 4011);
/** The same build with the isolated pages host (docs/FUNNELS.md "The pages host"); on the main app custom pages keep the opaque sandbox. */
export const PAGES_APP_PORT = Number(process.env.E2E_PAGES_APP_PORT ?? 3120);
export const PAGES_APP_URL = `http://localhost:${PAGES_APP_PORT}`;
export const PAGES_ORIGIN = `http://pages.localhost:${PAGES_APP_PORT}`;
export const APP_URL = `http://localhost:${APP_PORT}`;
export const R2_APP_URL = `http://localhost:${R2_APP_PORT}`;
export const R2_URL = `http://localhost:${R2_PORT}`;
export const MOCK_URL = `http://localhost:${MOCK_PORT}`;
/** The WhatsApp channel sign-in codes go out from (OTP_WHATSAPP_CHANNEL_ID), on the app with R2 only: the main app has WhatsApp sign-in off. */
export const OTP_CHANNEL_ID = "5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6";
export const AUTH_URL = `http://localhost:${AUTH_PORT}`;
export const CRON_SECRET = "e2e-cron-secret";
export const MEETING_BOT_SECRET = "e2e-meeting-bot-secret-0123456789abcdef";
export const INBOUND_TOPIC = "arn:aws:sns:ap-south-1:123456789012:ses-inbound-e2e";
export const INBOUND_DOMAIN = "reply.e2e.test";
/** The Facebook Page every e2e Facebook Login grants (servers/mocks.ts). */
export const GRAPH_PAGE_ID = "111222333";
/** The Google account every e2e Google Calendar connection signs in as (servers/mocks.ts). */
export const GOOGLE_ACCOUNT = "dr.priya.calendar@gmail.com";

/** ASR's own Razorpay account, billing agencies for their plan (servers/mocks.ts knows the plans). */
export const PLATFORM_RAZORPAY = { keyId: "rzp_test_asr", secret: "asr_platform_secret", webhookSecret: "asr_platform_webhook" };
/** Plan ids → price per charge in paise, GST included (₹2,999 and ₹9,999 a month). */
export const PLATFORM_PLANS: Record<string, { amount: number; currency: string }> = {
  plan_asrStarter: { amount: 299_900, currency: "INR" },
  plan_asrPro: { amount: 999_900, currency: "INR" },
};

/** The test database (created fresh by servers/start.ts). */
export function e2eDatabaseUrl() {
  const base = new URL(process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:54329/postgres");
  base.pathname = "/asr_e2e";
  return base.toString();
}

/** Settings the web app is built with (NEXT_PUBLIC_*, inlined at build time). */
export const buildEnv = {
  NEXT_PUBLIC_SUPABASE_URL: AUTH_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_e2e",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_R2_PUBLIC_URL: `${R2_URL}/asr-public`,
  NEXT_PUBLIC_PAGES_ORIGIN: PAGES_ORIGIN,
};

/** The Google accounts the Drive import tests sign up and connect with (a retried test takes the next one). */
export const DRIVE_ACCOUNTS = ["drive-0@e2e.test", "drive-1@e2e.test", "drive-2@e2e.test"];

/** What the app with R2 and the Drive import worker have on top. */
export const r2Env = {
  R2_ENDPOINT: R2_URL,
  R2_ACCESS_KEY_ID: "e2e-r2-key",
  R2_SECRET_ACCESS_KEY: "e2e-r2-secret",
  R2_PUBLIC_BUCKET: "asr-public",
  R2_PRIVATE_BUCKET: "asr-private",
  // The meeting notetaker is on here only (tests/350-meeting-notetaker.spec.ts): the main app shows it as not set up.
  MEETING_BOT_SECRET,
  GROQ_API_KEY: "gsk_e2e",
  GOOGLE_DRIVE_OAUTH_CLIENT_ID: "e2e-drive-client",
  GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "e2e-drive-secret",
  DRIVE_IMPORT_ACCOUNTS: DRIVE_ACCOUNTS.join(","),
};

/** Everything the app process needs at run time. No real keys: outside calls go to servers/mocks.ts. */
export function runtimeEnv(preloadPath: string): Record<string, string> {
  return {
    ...buildEnv,
    // The build knows the pages host; only the app on PAGES_APP_PORT serves custom pages from it.
    PUBLIC_PAGES_ORIGIN: "off",
    NODE_ENV: "production",
    PORT: String(APP_PORT),
    // E2E_APP_DATABASE_URL: the app alone through another address (scripts/perf/latency-proxy.py adds latency).
    DATABASE_URL: process.env.E2E_APP_DATABASE_URL ?? e2eDatabaseUrl(),
    APP_URL,
    APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    CRON_SECRET,
    ALLOW_AGENCY_SIGNUP: "true",
    // The older specs drive the classic page editor; the builder's own spec opens it with ?builder=new.
    PAGE_BUILDER: "off",
    E2E_MOCK_URL: `http://127.0.0.1:${MOCK_PORT}`,
    // Form uploads, Messages' files and Client Hub chat files talk to fake-auth's Storage with this key (packages/core/src/form-files.ts,
    // member-message-files.ts, comm-hub.ts) and sign-in codes ask fake-auth for magic-link tokens with it (login-otp.ts); SUPABASE_SECRET_KEY stays unset.
    E2E_FORM_FILES_KEY: "e2e-form-files",
    // Like Vercel's runtime: require() of an ES module fails (ERR_REQUIRE_ESM), so a dependency that only works with
    // Node's require(esm) breaks the e2e run instead of production (the 7 Dec PDF export outage, #477 / #478).
    NODE_OPTIONS: `--import=${preloadPath} --no-experimental-require-module`,
    // Built-in email through the SES mock; replies through the SNS mock.
    AWS_SES_ACCESS_KEY_ID: "AKIAE2EEXAMPLE",
    AWS_SES_SECRET_ACCESS_KEY: "e2e-secret",
    AWS_SES_REGION: "ap-south-1",
    AWS_SES_CONFIGURATION_SET: "asr-e2e",
    AWS_SES_ACCOUNT_ID: "123456789012",
    EMAIL_SHARED_DOMAIN: "mail.e2e.test",
    SES_INBOUND_DOMAIN: INBOUND_DOMAIN,
    AWS_SES_INBOUND_TOPIC_ARN: INBOUND_TOPIC,
    RESEND_API_KEY: "re_e2e",
    // WhatsApp (QR): the worker is the mock's (servers/mocks.ts), which takes every message.
    WHATSAPP_WORKER_URL: `http://127.0.0.1:${MOCK_PORT}/svc/wa-worker`,
    WHATSAPP_WORKER_SECRET: "e2e-whatsapp-worker-secret-0123456789",
    COMPOSIO_API_KEY: "ak_e2e",
    // Web Push (a key pair made for the tests only; pushes go to the FCM mock).
    VAPID_PUBLIC_KEY: "BIPwYrX0qU6Q9H8p6DcLIcBnWWTHTDWzBM69W_2Bti3zVnd46Xjg92AJJkl3ImYndmeVzhlmSdesU6msZC53ZM4",
    VAPID_PRIVATE_KEY: "kknJ_Y_W44v2tMKrGQLnnvNyK09wnghJ0RjbHZYcyHk",
    EMAIL_FROM: "ASR <noreply@e2e.test>",
    // The social planner's Facebook app (Graph calls go to the mock; the login dialog is stubbed by the tests).
    SOCIAL_META_APP_ID: "e2e-social-app",
    SOCIAL_META_APP_SECRET: "e2e-social-secret",
    // People's own Google calendars (token swaps, free/busy and events go to the mock; the consent screen is stubbed by the tests).
    GOOGLE_OAUTH_CLIENT_ID: "e2e-google-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "e2e-google-secret",
    // Google Analytics (docs/GOOGLE_ANALYTICS.md): its own OAuth app; the e2e tests only follow Connect to Google's screen.
    GOOGLE_MARKETING_OAUTH_CLIENT_ID: "e2e-ga-client",
    GOOGLE_MARKETING_OAUTH_CLIENT_SECRET: "e2e-ga-secret",
    // As in production: with ASR's own Google app set, Connect Google Calendar goes to it; Google Calendar connected
    // earlier through Composio (still used until a reconnect) is covered by packages/core/test/google-composio.test.ts.
    // Agencies paying ASR for their plan (subscriptions and payments go to the Razorpay mock; Checkout is stubbed by the tests).
    PLATFORM_RAZORPAY_KEY_ID: PLATFORM_RAZORPAY.keyId,
    PLATFORM_RAZORPAY_KEY_SECRET: PLATFORM_RAZORPAY.secret,
    PLATFORM_RAZORPAY_WEBHOOK_SECRET: PLATFORM_RAZORPAY.webhookSecret,
    PLATFORM_RAZORPAY_PLAN_STARTER: "plan_asrStarter",
    PLATFORM_RAZORPAY_PLAN_PRO: "plan_asrPro",
    PLATFORM_PLAN_PRICES: JSON.stringify({ starter: "₹2,999 / month", pro: "₹9,999 / month" }),
  };
}
