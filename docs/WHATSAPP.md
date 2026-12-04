# WhatsApp (Cloud API) onboarding

Clients send and receive WhatsApp through the official **WhatsApp Business Cloud API**, under
**Conversations → Channels → WhatsApp**. Meta bills each client's conversations to the client's own
WhatsApp Business Account, so ASR pays nothing per message.

There are two ways to connect, and both end up as the same channel (`messaging_channels`, kind `whatsapp`):

| | Manual setup (works today) | Connect with Facebook (Embedded Signup) |
|---|---|---|
| Who makes the Meta app | The client makes their own | ASR's one Meta app, for every client |
| What the client does | 8 steps in Meta, then pastes the token, app secret and IDs | Signs in with Facebook and picks or creates the business, WhatsApp account and number |
| Webhook | `/api/channels/whatsapp/<channel id>`, signed with the client's app secret | `/api/channels/whatsapp` (one for all), signed with ASR's app secret, routed by phone number id |
| Switch | Always on | `WHATSAPP_EMBEDDED_SIGNUP_ENABLED=true` plus ASR's Meta app variables (below) |

The manual route stays available as a fallback ("Set up manually") even when Embedded Signup is on.

The third channel, **WhatsApp (QR)**, is the unofficial linked-device route through `apps/worker`.
It's unrelated to this page.

## Manual setup: the in-app guide

The channels page shows a numbered guide with direct links:

1. **Meta business portfolio** in [Meta Business Suite](https://business.facebook.com/overview).
2. **Business app with WhatsApp**: [developers.facebook.com → Create app](https://developers.facebook.com/apps/creation/), type Business, then add the WhatsApp product.
3. **Number, display name, payment method**: in [WhatsApp Manager](https://business.facebook.com/wa/manage/phone-numbers/), add and verify the number, set the display name (Meta reviews it), and add a payment method.
4. **Permanent token**: [Business Settings → System users](https://business.facebook.com/settings/system-users).
   - Add an admin system user.
   - **Assign assets**: the app and the WhatsApp Business Account, both with full control.
   - **Generate token**: pick the app, set it to never expire, and tick `whatsapp_business_messaging` and `whatsapp_business_management`.
5. **App secret**: App settings → Basic.
6. **Phone number ID and WhatsApp Business Account ID**: WhatsApp → API setup. Then click **Connect WhatsApp** and paste everything.
7. **Webhook**: WhatsApp → Configuration. Paste the callback URL and verify token shown in the app, then subscribe to `messages` and `message_template_status_update`.
8. **Live mode**: App settings → Basic. Add a privacy policy URL, then switch App mode to Live.

### Live checks

Once a number is connected, each step is checked live with Meta using the saved token
(`whatsappSetupChecks` in `packages/core/src/whatsapp-onboarding.ts`). The checks run on the server
only; the token never reaches the browser. Each check shows as *Done*, *To do* or *Can't tell yet*:

| Step | How it's checked |
|---|---|
| Business | the WABA's `owner_business_info` |
| App | `debug_token`: the token is valid, and for which app |
| Number | the phone number's `code_verification_status` and `name_status` |
| Payment | the WABA's `primary_funding_id` |
| Token | `debug_token`: both scopes present, and `expires_at = 0` (never expires) |
| App secret | a call with `appsecret_proof`; Meta refuses it if the secret doesn't belong to the token's app |
| IDs | phone number ID and WABA ID are both saved |
| Webhook | `settings.lastWebhookAt`, noted by `app.whatsapp_webhook_seen` on every signed webhook (at most every 5 min); otherwise `/{waba}/subscribed_apps` |
| Live | a real incoming message has arrived (`settings.lastInboundAt`). Meta's API doesn't expose the app mode, and apps in Development mode only get test webhooks |

## Connect with Facebook (Embedded Signup)

### How it works

1. The **Connect with Facebook** button loads the Facebook JS SDK. It calls `FB.login` with:
   - `config_id = META_ES_CONFIG_ID`
   - `response_type: "code"` and `override_default_response_type: true`
   - `extras: { setup: {}, sessionInfoVersion: "3" }`, plus `featureType: "whatsapp_business_app_onboarding"` when the client ticks "keep using the WhatsApp Business app" (coexistence).
2. Meta's window posts a `WA_EMBEDDED_SIGNUP` message (`FINISH…`) with `waba_id` and `phone_number_id`. `FB.login` returns a one-time `code`. The page sends both to `completeEmbeddedSignupAction`; admins only.
3. On the server (`completeEmbeddedSignup`):
   1. **Exchange the code**: `GET /oauth/access_token` with `META_APP_ID` and `META_APP_SECRET`. This gives a business token.
   2. **Subscribe** ASR's app to the client's WABA: `POST /{waba}/subscribed_apps`. That makes the WABA's webhooks come to ASR's app webhook.
   3. **Register** the number for the Cloud API: `POST /{phone}/register` with `{messaging_product: "whatsapp", pin}`.
      - The PIN is the one the client typed if the number already has two-step verification. Otherwise a new random 6-digit PIN is set and stored encrypted.
      - Coexistence numbers are skipped: they stay registered on the WhatsApp Business app.
   4. **Check** the number (`display_phone_number`).
   5. **Save** the channel as the signed-in admin (RLS):
      - settings: `{phoneNumberId, wabaId, mode: "embedded", coexistence, connectedAt}`;
      - encrypted secret: `{accessToken, pin}`;
      - no verify token.
   - A number already connected to another account here is refused (`embeddedNumberTaken`, with `app.whatsapp_embedded_channels`).
4. **Webhook** `/api/channels/whatsapp` (`handleWhatsAppAppWebhook`):
   - checks `X-Hub-Signature-256` with `META_APP_SECRET`;
   - splits the payload by change and routes each with `app.whatsapp_embedded_channels`: messages and receipts by `value.metadata.phone_number_id`, template reviews (`message_template_status_update`, no phone number) by the WABA id in `entry.id`;
   - then stores them exactly like the manual webhook (`applyWhatsAppEvents`).
   - The GET handshake compares `hub.verify_token` with `META_WEBHOOK_VERIFY_TOKEN`.
5. **Disconnect**:
   - Calls `DELETE /{waba}/subscribed_apps`, best effort, unless another account here uses another number of the same WABA.
   - Then removes the channel. The number stays registered with WhatsApp, so the client can connect it elsewhere.
6. Sending, templates, broadcasts and automations are unchanged: they read `accessToken` and `phoneNumberId` / `wabaId` from the channel.

### Environment variables (Vercel)

| Variable | What |
|---|---|
| `WHATSAPP_EMBEDDED_SIGNUP_ENABLED` | `true` shows the button. Leave it unset until the Meta setup below is done |
| `META_APP_ID` | ASR's WhatsApp Meta app ID (public; sent to the browser for the SDK) |
| `META_APP_SECRET` | that app's secret (server only): code exchange and webhook signatures |
| `META_ES_CONFIG_ID` | the Embedded Signup configuration ID (public) |
| `META_WEBHOOK_VERIFY_TOKEN` | any long random string, also pasted in Meta's webhook settings |
| `META_GRAPH_VERSION` | optional; Graph API version for these calls (default `v27.0`, shared with the Conversions API) |

The button only appears when the flag is on and the app ID, config ID and app secret are all set.

## What ASR must set up in Meta

ASR is a verified Meta business and Tech Provider. The WhatsApp app now exists: **ASR Send**, App ID
`1214271043928827`, Embedded Signup configuration ID `1812371086550816`. Both IDs are public: they go in
`META_APP_ID` and `META_ES_CONFIG_ID`. The app secret never goes in the repo. The PM sets the env vars, the webhook
and App Review (5 Dec 2026). The full list, for reference:

1. **Create the app**: [developers.facebook.com → Create app](https://developers.facebook.com/apps/creation/), use case *Other* → type **Business**. Connect it to ASR's verified business portfolio.
2. **Add products**: **WhatsApp**, and **Facebook Login for Business**.
3. **Facebook Login for Business → Settings**:
   - Client OAuth login: on. Web OAuth login: on. Login with the JavaScript SDK: on.
   - Allowed domains for the JavaScript SDK: `https://crm.asrmediapro.com`, plus every agency white-label app domain that should show the button.
   - Valid OAuth redirect URIs: `https://crm.asrmediapro.com/`.
4. **Embedded Signup configuration**: Facebook Login for Business → Configurations → **Create configuration**:
   - Login variation: **WhatsApp Embedded Signup**.
   - Access token: **System-user access token**, never expiring.
   - Assets: **WhatsApp accounts**.
   - Permissions: `whatsapp_business_management` and `whatsapp_business_messaging`.
   - Copy the **Configuration ID** into `META_ES_CONFIG_ID`.
5. **Webhook**: App → WhatsApp → Configuration:
   - Callback URL: `https://crm.asrmediapro.com/api/channels/whatsapp`.
   - Verify token: the value of `META_WEBHOOK_VERIFY_TOKEN`. Set the env var in Vercel and deploy *before* clicking Verify.
   - Subscribe to the fields **messages** and **message_template_status_update**.
6. **App settings → Basic**:
   - App icon and category.
   - Privacy policy URL `https://crm.asrmediapro.com/privacy`.
   - Terms URL `https://crm.asrmediapro.com/terms`.
   - User data deletion: the instructions URL (the privacy page).
   - Copy the **App ID** and **App secret** into `META_APP_ID` and `META_APP_SECRET`.
7. **App Review**: request **Advanced Access** for `whatsapp_business_management` and `whatsapp_business_messaging`.
   - Each needs a screen recording and a short description of how the app uses it.
   - Until approved, only people with a role on the app (and their own business assets) can complete Embedded Signup.
8. **Live mode**: once the review passes, switch App mode to **Live** at the top of the dashboard.
9. Set the five env vars in Vercel (Production) and redeploy. Then connect a test number end to end.

### What the reviewer demo needs

Meta's reviewers watch screen recordings, so record them in English with the UI in English. For each permission:

- **`whatsapp_business_messaging`**:
  - In the CRM, open Conversations, pick a contact and send a WhatsApp message from the connected number.
  - On a phone, show it arriving in WhatsApp.
  - Reply from the phone and show the reply arriving in the CRM inbox.
- **`whatsapp_business_management`**:
  - Show **Connect with Facebook** completing Embedded Signup: pick the business, WABA and number.
  - Then Conversations → Templates: create a template, submit it, and show it in WhatsApp Manager with its review status.
  - Show the status coming back into the CRM.
- Also include:
  - **Test login**: a demo agency, a client account and an admin login the reviewer can use, written in the review notes. The reviewer needs a real WhatsApp number to test messaging, so describe in the notes that they can use their own number through Embedded Signup.
  - **Description**: one paragraph each on what the app does (a CRM where small businesses message their own customers), why it needs each permission, and that each business pays Meta for its own conversations.
  - **Policy pages**: the privacy policy and data deletion pages reachable without signing in.

## Database

Migration `0226_whatsapp_onboarding_fns.sql` adds two functions. Both are `SECURITY DEFINER` and granted to `app_service` only:

- `app.whatsapp_embedded_channels(phone_number_id, waba_id)`: the Embedded Signup channels an app-level webhook is for.
- `app.whatsapp_webhook_seen(channel_id, inbound)`: notes `lastWebhookAt` / `lastInboundAt` in the channel's settings for the guide.

## Tests

- `packages/core/test/whatsapp-onboarding.test.ts`, with a mocked Meta; no real credentials:
  - the flag and config;
  - the verify token;
  - the code swap, subscribe, register (PIN) and encrypted save;
  - admin-only connect, and a number in one account only;
  - app webhook routing and signature;
  - live checks for both routes;
  - releasing the WABA on disconnect.
- `packages/db/test/rls.test.ts`: both functions refuse users and anon.
