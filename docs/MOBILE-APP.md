# The ASR CRM phone app (iPhone and Android)

`apps/mobile` is a thin [Capacitor](https://capacitorjs.com) shell around the live web app. Every screen comes from
`https://crm.asrmediapro.com`, so a web deploy updates the app too; a store release is needed only when something in
`apps/mobile` changes. What the app adds is reliable native push for Team Chat, direct messages, announcements and calls.

| | |
| --- | --- |
| Name | ASR CRM |
| Bundle ID / package name | `com.asrmediapro.crm` |
| Opens | `https://crm.asrmediapro.com` (`server.url` in `apps/mobile/capacitor.config.ts`) |
| iOS | 15 and later, Swift Package Manager (no CocoaPods) |
| Android | 7 (API 24) and later, target API 36 |
| Cost | Apple Developer Program 99 USD a year, Google Play 25 USD once; APNs and Firebase Cloud Messaging are free |

**Phase 1 (this version)**: notifications as below; an incoming call shows a time-sensitive notification with a 28-second
ring. **Phase 2**: real full-screen ringing on the lock screen (see the end).

## What still has to be set up

The code is complete, but these need ASR's own accounts:

1. Apply migration `1510_device_push_tokens` to production before the web deploy that uses it.
2. Apple Developer and Google Play Console accounts, in the company's name.
3. The APNs key and the Firebase project (next two sections), and their settings in Vercel.
4. The demo account for reviewers.
5. A Mac with Xcode for the iOS build. Android can be built on any computer.

## Apple push (APNs) key

1. [developer.apple.com](https://developer.apple.com/account) → Certificates, Identifiers & Profiles → **Identifiers** →
   **+** → App IDs → App. Bundle ID (explicit) `com.asrmediapro.crm`. Turn on **Push Notifications** and
   **Time Sensitive Notifications**.
2. **Keys** → **+** → name it, tick **Apple Push Notifications service (APNs)**, choose Sandbox & Production, register and
   download the `.p8` file. Apple lets you download it **once**; keep it in the password manager, never in git.
3. In Vercel → Settings → Environment Variables (Production, sensitive):
   - `APNS_KEY_ID`: the key's 10 characters
   - `APNS_TEAM_ID`: the 10 characters under Membership details
   - `APNS_PRIVATE_KEY`: the `.p8` file's text, `-----BEGIN` line included (or the file in base64)
   - `APNS_BUNDLE_ID`: only if the bundle ID ever differs
4. Redeploy.

A build run from Xcode gets a sandbox token and TestFlight / App Store builds a production one. The server tries
production first and then the sandbox, so both work with the same settings.

## Firebase (Android push)

1. [console.firebase.google.com](https://console.firebase.google.com) → create a project (Analytics isn't needed) → add an
   **Android** app with package name `com.asrmediapro.crm`.
2. Download **`google-services.json`** to `apps/mobile/android/app/google-services.json`. It's git-ignored: each computer
   that builds the app needs it. Without it a release build is refused, and a debug build stops when the app asks for push.
3. Project settings → Service accounts → **Generate new private key**. Put the whole JSON file (as text or base64) in Vercel
   as `FCM_SERVICE_ACCOUNT_JSON` (Production, sensitive) and redeploy. A service account with only the "Firebase Cloud
   Messaging API Admin" role is enough. This one **is** a secret; `google-services.json` isn't, but stays out of git too.

**`GoogleService-Info.plist` isn't needed.** iPhones are reached through Apple directly, so the iOS app has no Firebase
in it. (It's git-ignored in case that changes.)

## Building

Once per computer: Node 22, pnpm, Android Studio (with the API 36 SDK; it brings Java 21) and, for iOS, a Mac with a
current Xcode.

```bash
pnpm install
```

```bash
pnpm --filter @asr/mobile run sync
```

Run `sync` after every `pnpm install` and after changing `capacitor.config.ts` or `www/`. It also rewrites
`ios/App/CapApp-SPM/Package.swift` and `android/capacitor.settings.gradle`, which point into `node_modules`; commit them
when they change.

To try a preview deploy or a local server instead of production (never for a store build; sync again without it after):

```bash
CAP_SERVER_URL=https://your-preview.example.com pnpm --filter @asr/mobile run sync
```

Icons, splash screens and the ring are made by `pnpm --filter @asr/mobile run assets` from the web app's ASR Media Pro logo and
committed. That logo is a 512 px picture, so the 1024 px App Store icon is slightly soft: point `SOURCE` in
`scripts/make-assets.mjs` at a larger export when there is one.

### iPhone (Xcode)

1. `pnpm --filter @asr/mobile run open:ios`
2. App target → Signing & Capabilities: choose ASR's team, "Automatically manage signing" on. Push Notifications and Time
   Sensitive Notifications are already there (`App.entitlements`).
3. Pick a real iPhone and press Run. Push needs a real phone, or a simulator on an Apple silicon Mac.

### Android (Android Studio)

1. Put `google-services.json` in place (above).
2. `pnpm --filter @asr/mobile run open:android`, wait for Gradle, and press Run on a phone or an emulator with Google Play.

### Check on each phone

- Sign in with an email code, allow notifications, then Your account → Notifications → send a test.
- With the app closed: a Team Chat message, a DM and a call each arrive, make a sound and open the right screen when tapped.
- With the app open: a message shows a notice inside the app, not for the chat on screen; a call rings in the app.
- The icon's count goes up while the app is closed and clears when it opens.
- Sign out: nothing more arrives on that phone. Sign in as someone else: only their notifications arrive.
- Flight mode: "This page didn't open", and Try again works once back online.

## TestFlight and the App Store

1. [App Store Connect](https://appstoreconnect.apple.com) → Apps → **+** → New App: iOS, name "ASR CRM", bundle ID
   `com.asrmediapro.crm`, SKU `asr-crm`.
2. In Xcode raise the build number for every upload (target → General → Build), choose "Any iOS Device", then
   Product → Archive → Distribute App → App Store Connect.
3. TestFlight: add the team as **internal testers** (no review). External testers need a short beta review.
4. For the App Store: screenshots, description, privacy policy `https://crm.asrmediapro.com/privacy`, support address, and
   the **App Privacy** answers (contact details, messages, photos, audio, user ID and device ID, linked to the person, for
   the app to work; no tracking). Encryption is already declared as exempt in `Info.plist`.
5. **App Review Information**: the demo email and code (below), and a note such as:

   > ASR CRM is a business tool for marketing agencies and their client accounts. Accounts are made by an agency's invitation;
   > there is no sign-up or purchase in the app. Sign in: enter the email above, tap "Email me a code", and enter the code
   > above (it is fixed for this demo account; no email is sent). The app uses native push for team chat, direct messages,
   > announcements and calls.

### Guidelines to know about

- **3.1.1 (in-app purchase)**: handled, see "Plans in the iPhone app".
- **4.2 (minimum functionality)**: Apple can turn down apps that are only a website. Native push for chat and calls is this
  app's case for being an app; say so in the review note. Phase 2's CallKit ringing makes it stronger.
- **4.5.4 (push)**: an app can't require notifications. The web app's "turn on notifications" screen isn't shown in the app.
- **4.8 (sign in with Apple)**: needed only when an app offers Google or similar sign-in. The app doesn't.
- **5.1.1(v) (deleting accounts)**: applies to apps where people can create an account. The app has no open signup.

## Play Closed Testing

1. [Play Console](https://play.google.com/console) → Create app: "ASR CRM", app, free.
2. Make an upload key once and keep it and its password in the password manager:

   ```bash
   keytool -genkeypair -v -keystore asr-crm-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
   ```

   Either choose it in Android Studio (Build → Generate Signed App Bundle), or create `apps/mobile/android/keystore.properties`
   (git-ignored) with `storeFile=` (full path), `storePassword=`, `keyAlias=upload` and `keyPassword=`, then:

   ```bash
   cd apps/mobile/android && ./gradlew bundleRelease
   ```

   The bundle is `android/app/build/outputs/bundle/release/app-release.aab`. Keep Play App Signing on.
3. Raise `versionCode` in `android/app/build.gradle` for every upload.
4. App content: privacy policy, ads (no), **App access** (the demo email and code, with the same note as Apple's), content
   rating, target audience (18 and over), Data safety (as in Apple's App Privacy).
5. Testing → Closed testing → create a track, upload the `.aab`, add testers' emails and send them the opt-in link. A
   *personal* developer account must run a closed test with 12 testers for 14 days before it can go public; a company
   account doesn't have to.

## The reviewers' demo account

Reviewers can't read our inbox, so one email can have a fixed sign-in code:

1. In a **client account made only for this** (made-up contacts, no real people's data), invite the demo email, for example
   `appreview@asrmediapro.com`, and accept the invitation. Don't add it to an agency's team, and don't turn on two-step
   sign-in for it.
2. In Vercel (Production) set `APP_REVIEW_DEMO_EMAIL` to that email and `APP_REVIEW_DEMO_OTP` to a random 6-digit code, then
   redeploy.
3. On `/login`: enter the email, "Email me a code", enter the fixed code. No email is sent.
4. **Remove both settings once the review is over**, and set them again for the next one.

Anyone who knows the pair can open that account, which is why it must hold nothing real. The usual limits still apply (5 codes
per 15 minutes, 5 tries each, 10 minutes). The code never works for platform staff or anyone on an agency's team, even if the
setting names one (`app.app_review_account_ok`). `packages/core/src/login-otp.ts` (`appReviewDemo`).

## How it works

### Telling the app apart

The app adds `ASRCRMApp/ios` or `ASRCRMApp/android` to its user agent. `nativeApp()` in `apps/web/src/lib/native-app.ts` reads it on
the server; `native-bridge.ts` checks it together with Capacitor's own `window.Capacitor` in the page. A user agent can be faked,
so it only changes what's shown and never gives anyone a right.

### Signing in

Email codes and passwords. Google sign-in is hidden (Google refuses it inside apps), and so are emailed sign-in links (they open
in the phone's browser) and open signup. Links to other sites open in the phone's browser, so connecting a Google, Meta or Zoom
account is best done on a computer. White-label agencies' people can use this app too, on ASR's address and with ASR's icon.

### Push tokens

- `NativeAppBridge` (`apps/web/src/components/native-app-bridge.tsx`, in `AppShell`) asks once for permission, registers, and saves the
  token with `POST /api/push/native` each time the app opens or comes back. That handles changed tokens and puts the badge back to 0.
- `device_push_tokens` (migration 1510): the person, `platform`, `push_provider`, `token`, `voip_token` (Phase 2), `device_id`,
  `app_version`, `badge_count`, `last_seen_at`, `disabled_at`. People see and remove only their own (RLS); saving goes only through
  `app.device_push_register`. A phone belongs to whoever signed in on it last, up to 10 phones each.
- `device_id` is a random id in an httpOnly cookie, so a phone's new token replaces its old one.
- Signing out removes the phone (`forgetNativeDevice`). So does "Turn off" in Your account → Notifications, which stays off until
  turned on again there. During "log in as" nothing is saved.

### Sending

`deliverPushes` in `packages/core/src/push.ts` sends every push to the person's browsers and phones; `push-native.ts` speaks to APNs
(HTTP/2, ES256 key) and FCM (HTTP v1) directly, with no SDK. Without keys for a platform, phones of that kind are skipped quietly.

| Sent for | Android channel | iPhone |
| --- | --- | --- |
| Team Chat and client chat messages, DMs, contacts' messages in assigned conversations | Messages | default sound |
| Messages in a topic named "Announcements"; team alerts (mentions, warnings, approvals) | Announcements | default sound |
| Incoming calls | Calls (28 s ring) | time-sensitive, `ring.wav` |
| "Answered" / "Declined", replacing the ring | Answered and ended calls (silent) | passive, silent |

- Each carries `title`, `body`, `badge`, `sound` and, as data, `url` (a path in the app), `kind`, `tag` and `topic`.
- Browsers get a ringing call again every 2 seconds; phones at most every 28, when their ring has ended.
- A token Apple or Google reports as gone, or that fails 10 times in a row, gets `disabled_at` and isn't used again until the phone
  registers it again. Rows off for 90 days are deleted.
- Android fixes a channel's sound and importance when it's first made. To change one, give it a new id in both
  `MainActivity.java` and `ANDROID_CHANNELS`.
- **Not covered**: members of a client's community or courses. They aren't users of the CRM, can't sign in to this app and have no push
  today, so community announcements to members still go by email and the portal's bell.

### Tapping a notification

The bridge takes `url` only if it's a path in the app (`appPath`), then hands it to the open page first: the call dock answers a
`?call=` link in place and never leaves a call under way. Otherwise it opens the link. Pushes that arrive while the app is open show a
notice in the page, except for calls (the call dock rings) and the chat already on screen.

### Plans in the iPhone app

Apple doesn't let an app sell digital plans, or point to where they're sold, outside in-app purchase. In the iPhone app
`hidePlanPurchases()` leaves out: prices, plan cards, Upgrade / Start trial / Change plan / Pay now on Plan & usage, the "Upgrade" menu
section and page, the client account's "Change plan" card and plan price, and pay links on paused pages. The server actions behind them
refuse too (`assertPlanPurchasesAllowed`). Usage, invoices and cancelling stay. Products, funnels, checkouts, payment gateways and
documents are untouched: those are what a business sells to its own customers. Android and browsers are unchanged.

**A new screen that sells or links to an ASR or client-account plan must check `hidePlanPurchases()`.**

## Phase 2: full-screen ringing

In place already: `voip_token` (the API and `app.device_push_register` take it), the call payload below, and one place each where native
code starts (`AppDelegate.swift`, `MainActivity.java`).

```json
{ "v": 1, "callId": "uuid", "callerName": "Dr Rao", "url": "/agency/<id>/chat?call=<uuid>", "expiresAt": "2026-12-24T10:01:00.000Z" }
```

It's sent today as `call` in the APNs body and, as a JSON string, in the FCM data (`NativeCallPayload`).

**iPhone (PushKit + CallKit)**

1. Add the "Voice over IP" and "Audio" background modes, and a small Capacitor plugin in `ios/App/App`.
2. At launch, a `PKPushRegistry` for `.voIP` gives a token; the web page sends it as `voipToken` with the ordinary one.
3. Server: return `voip_token` from `app.push_targets`, and send calls to it with `apns-push-type: voip`, topic
   `com.asrmediapro.crm.voip`, `apns-expiration: 0`, body `{ "call": … }`, instead of the alert. The same APNs key works. Record a gone VoIP
   token apart from the ordinary one.
4. `didReceiveIncomingPush` must call `CXProvider.reportNewIncomingCall` **every time**, even for a call that has ended (report, then end
   it): iOS stops the app and then its VoIP pushes otherwise.
5. Answer opens `url` in the web view, where the call dock answers it; End calls `POST /api/comm-calls/<id>/decline`. When the call stops
   ringing, end it with `reportCall(with:endedAt:reason:)`.
6. **Try this first**: the call's audio is WebRTC inside the web view, and CallKit wants to own the audio session. Answering from a locked
   phone may not start the web view's microphone. If so, the call itself has to move to native WebRTC, which is much more work.

**Android (ConnectionService)**

1. Send calls as a data-only, high-priority FCM message (no `notification`), so the app's own code runs even when it's closed.
2. A `FirebaseMessagingService` that handles `kind = call` and passes everything else to Capacitor's. Android allows only one, so it
   extends Capacitor's `MessagingService` and replaces it in the manifest.
3. Report the call to Telecom with a self-managed `ConnectionService` (or Jetpack's `core-telecom`), and show a
   `NotificationCompat.CallStyle` notification with a full-screen intent. Needs `MANAGE_OWN_CALLS`, `USE_FULL_SCREEN_INTENT` (declared in Play
   Console as a calling app) and a `phoneCall` / `microphone` foreground service while on the call.
4. Answer and decline as on the iPhone; a later `kind = call-ended` or `missed-call` message stops the ringing.

Choose the new way by `app_version`, so phones with the Phase 1 app keep getting the ordinary notification.
