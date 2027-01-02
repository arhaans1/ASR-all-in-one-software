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

**Version 1.0**: notifications as below; an incoming call shows a time-sensitive notification with a 28-second ring. **Version 1.1**: calls
ring on the lock screen like a phone call (see "Calls"). **Version 1.2**: new sales have their own sound.

## What still has to be set up

The code is complete, but these need ASR's own accounts:

1. Apply migration `1511_native_calls` to production before the web deploy that uses it (`1510_device_push_tokens` is applied).
2. Apple Developer and Google Play Console accounts, in the company's name.
3. The APNs key and the Firebase project (next two sections), and their settings in Vercel.
4. The demo account for reviewers.
5. For the iPhone app, the TestFlight workflow (below) or a Mac with Xcode. Android can be built on any computer.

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

**`GoogleService-Info.plist` isn't needed to build on a Mac.** iPhones are reached through Apple directly, so the iOS app has no
Firebase in it. The TestFlight workflow puts the file in the app from a secret, ready for when that changes. It's git-ignored and
not listed in the Xcode project, which wouldn't build without it: `scripts/ios-release-project.mjs` lists it in the workflow's checkout.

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
- Tap a message's notification with the app swiped away, in the background on another page, and on another client's chat or another topic of
  the same client: its own topic opens each time. Then close the app and open it from its icon and from the recent apps: not that chat.
- With the app open: a message shows a notice inside the app, not for the chat on screen; a call rings in the app.
- The icon's count goes up while the app is closed and clears when it opens.
- Sign out: nothing more arrives on that phone. Sign in as someone else: only their notifications arrive.
- Flight mode: "This page didn't open", and Try again works once back online.

## TestFlight and the App Store

1. [App Store Connect](https://appstoreconnect.apple.com) → Apps → **+** → New App: iOS, name "ASR CRM", bundle ID
   `com.asrmediapro.crm`, SKU `asr-crm`.
2. Upload a build: GitHub → Actions → **iPhone app to TestFlight** → Run workflow ("The TestFlight workflow" below). Or by hand, in
   Xcode: raise the build number (target → General → Build), choose "Any iOS Device", then Product → Archive → Distribute App → App
   Store Connect.
3. TestFlight: add the team as **internal testers** (no review). External testers need a short beta review.
4. For the App Store: screenshots, description, privacy policy `https://crm.asrmediapro.com/privacy`, support address, and
   the **App Privacy** answers (contact details, messages, photos, audio, user ID and device ID, linked to the person, for
   the app to work; no tracking). Encryption is already declared as exempt in `Info.plist`.
5. **App Review Information**: the demo email and code (below), and a note such as:

   > ASR CRM is a business tool for marketing agencies and their client accounts. Accounts are made by an agency's invitation;
   > there is no sign-up or purchase in the app. Sign in: enter the email above, tap "Email me a code", and enter the code
   > above (it is fixed for this demo account; no email is sent). The app uses native push for team chat, direct messages,
   > announcements and calls.

### The TestFlight workflow

`.github/workflows/ios-testflight.yml` builds, signs and uploads the iPhone app on a GitHub Mac. It runs only by hand:

- `marketing_version`: the version people see, `1.2` unless changed.
- `build_number`: empty takes the workflow's run number. Apple takes each build number once per version, and it must be higher than the
  last one of that version. "Re-run jobs" keeps the run number, so after an upload start a new run instead.

| Repository secret | What it is |
| --- | --- |
| `IOS_DIST_CERT_P12_B64`, `IOS_DIST_CERT_PASSWORD` | The Apple Distribution certificate with its key (`.p12`, exported with OpenSSL's `-legacy`) in base64, and its password |
| `IOS_PROVISIONING_PROFILE_B64` | The App Store profile "ASR CRM App Store" in base64 |
| `IOS_GOOGLE_SERVICE_INFO_PLIST_B64` | Firebase's `GoogleService-Info.plist` in base64 |
| `ASC_API_KEY_P8_B64`, `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID` | The App Store Connect API key in base64, its id and the issuer id |

- The certificate and the profile last a year: replace both secrets then. A new certificate needs a new profile.
- The profile must allow everything in `App.entitlements`: Push Notifications (production) and Time Sensitive Notifications. After turning
  one on for the App ID, make the profile again. The workflow says so before it builds.
- `aps-environment` comes from the target's `APS_ENVIRONMENT` setting: `development` in Debug, `production` in Release.
- Signing by hand is set only in the workflow's checkout (`scripts/ios-release-project.mjs`), so Xcode on a Mac keeps signing automatically.

### Guidelines to know about

- **3.1.1 (in-app purchase)**: handled, see "Plans in the iPhone app".
- **4.2 (minimum functionality)**: Apple can turn down apps that are only a website. Native push for chat and calls is this
  app's case for being an app, with calls that ring through CallKit; say so in the review note.
- **4.5.4 (push)**: an app can't require notifications. Neither the app nor the web app does.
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
- **Android's Back button** goes to the page before, or puts the app away when there's none. Something open over the page can take it first:
  `takeBack(close)` (`lib/back-event.ts`), the last opened first. Every `Dialog` and `Sheet` does (the same as its X, so "Add contact" asks
  "Discard this contact?" when something is filled in), and so do the phone's side menu (the member
  portal's too) and the "who reacted" panel in chats.
  The browser's own Back button does the same, in the app's web pages and in any browser: an extra history entry is added while
  something is open, and passed over by later Backs (`back-event.ts`). Listen for Back with `takeBack`, not your own `popstate` entry.
- `device_push_tokens` (migration 1510): the person, `platform`, `push_provider`, `token`, `voip_token`, `call_version` ("Calls"), `device_id`,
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
| Incoming calls, to phones that don't ring by themselves ("Calls") | Calls (28 s ring) | time-sensitive, `ring.wav` |
| New sales, unless the person switched the sound off (then Announcements) | Sales ("cha-ching", 1.3 s) | `sale.wav` |
| "Answered" / "Declined", replacing the ring | Answered and ended calls (silent) | passive, silent |

- Each carries `title`, `body`, `badge`, `sound` and, as data, `url` (a path in the app), `kind`, `tag` and `topic`.
- Browsers get a ringing call again every 2 seconds; phones at most every 28, when their ring has ended.
- A token Apple or Google reports as gone, or that fails 10 times in a row, gets `disabled_at` and isn't used again until the phone
  registers it again. Rows off for 90 days are deleted.
- Android fixes a channel's sound and importance when it's first made. To change one, give it a new id in both
  `MainActivity.java` and `ANDROID_CHANNELS`.
- **The sale sound** (docs/PUSH.md "Sales and payments") is made by `scripts/make-assets.mjs`, so it needs no licence, and came with
  version 1.2. Older iPhone apps play the ordinary sound; older Android ones, without the Sales channel, show sales under Messages.
- **Not covered**: members of a client's community or courses. They aren't users of the CRM, can't sign in to this app and have no push
  today, so community announcements to members still go by email and the portal's bell.

### Tapping a notification

The bridge takes `url` only if it's a path in the app (`appPath`), then hands it to the open page first: the call dock answers a
`?call=` link in place and never leaves a call under way. Otherwise it opens the link. Pushes that arrive while the app is open show a
notice in the page, except for calls (the call dock rings) and the chat already on screen.

- **The app was closed.** Capacitor's push plugin reads the tap (Android: the extras of `MainActivity`'s intent; iPhone: the notification
  centre, and `SceneDelegate` hands over the one that opened the app) and keeps it until a page listens for it. `/` first goes to the
  person's home, or to sign-in; the bridge there then opens the chat.
- **The bridge is on every signed-in page, for browsers too**, where it does nothing. The page decides by its own user agent and
  `window.Capacitor`, not the server by the request's: a page load that goes through the service worker can reach the server without
  the app's user agent, and a page without the bridge leaves the person on their home screen. For the same reason the app has no
  service worker: `registerServiceWorker` takes out one that's there.
- **A chat is already open.** The bridge also refreshes the page, as the router keeps pages for 30 seconds, and the chat pane follows the
  address to the other topic or thread (`show` in `use-comm-feed.ts`). Coming back on screen, a chat reads what's new at once.
- **Opened again from the recent apps.** Android starts a closed app with its first intent; `MainActivity` drops a tap it already had, so
  the old chat doesn't open again.

### Plans in the iPhone app

Apple doesn't let an app sell digital plans, or point to where they're sold, outside in-app purchase. In the iPhone app
`hidePlanPurchases()` leaves out: prices, plan cards, Upgrade / Start trial / Change plan / Pay now on Plan & usage, the "Upgrade" menu
section and page, the client account's "Change plan" card and plan price, and pay links on paused pages. The server actions behind them
refuse too (`assertPlanPurchasesAllowed`). Usage, invoices and cancelling stay. Products, funnels, checkouts, payment gateways and
documents are untouched: those are what a business sells to its own customers. Android and browsers are unchanged.

**A new screen that sells or links to an ASR or client-account plan must check `hidePlanPurchases()`.**

## Calls

From version 1.1 (build 2) the app rings by itself, also on a locked phone or when it was closed: with CallKit on iPhones and with a
self-managed `ConnectionService` and a full-screen `CallStyle` notification on Android. The call itself, its sound included, stays the web
page's (WebRTC in the call dock, docs/COMM-HUB.md); the native side rings, takes Answer and Decline, and keeps the app going.

### Which phones ring this way

The page asks the app's `AsrCalls` plugin for its `version` and saves it with the token (`calls` → `device_push_tokens.call_version`,
migration 1511). `ringsByItself()` in `push-native.ts` then needs `call_version` 1 or more and, on an iPhone, a working `voip_token`. Every other
phone, version 1.0 included, gets the ordinary call notification above. It's a capability and not `app_version`, so a build can't be
mistaken for one it isn't; raise `NATIVE_CALLS_VERSION` and both plugins' `version` for a change older apps can't take.

### What's sent

```json
{ "v": 1, "callId": "uuid", "callerName": "Dr Rao", "url": "/agency/<id>/chat?call=<uuid>", "expiresAt": "2026-12-24T10:01:00.000Z", "state": "missed" }
```

`state` (`answered`, `declined`, `missed`, `cancelled`) is there only when the ringing should stop.

| | iPhone | Android |
| --- | --- | --- |
| It rings | One PushKit push to `voip_token`: `apns-push-type: voip`, topic `com.asrmediapro.crm.voip`, `apns-expiration: 0`, body `{ "call": … }`. If Apple refuses it, the ordinary notification | One data-only, high-priority FCM message, `kind: call`, 60 s to live |
| It stopped | A PushKit push with `state`, to the phones that rang | `kind: call-ended` or `missed-call` |
| It was missed | An ordinary "Missed call" notification too | The app shows it itself |

- Phones that ring by themselves are told once, not every 28 seconds.
- `app.native_voip_sent` records what Apple says about `voip_token` in `voip_failures` and `voip_disabled_at`, apart from the ordinary token: a dead
  PushKit token means ordinary call notifications, not a silent phone. Sending it again turns it on again.
- The phone that answered or declined isn't told to stop (`app.device_call_done`, by its device cookie): iOS would show the call for a moment.
- If the "stopped" push never comes, the phone stops by itself after 60 seconds.

### Answer, Decline and the page

`apps/web/src/lib/native-calls.ts` is the page's side; `CallsPlugin.swift` and `CallsPlugin.java` are the same plugin, so keep them in step.

- **Answer** sends `answered` with `url` to the page (kept until the page is there): the call dock answers in place, or the link opens. If no page
  takes the call within 45 seconds, it ends.
- **Decline** calls `POST /api/comm-calls/<id>/decline` natively with the web view's cookies, so it works with no page. Cookies the server sets are put
  back in the web view: the session may have been renewed.
- The page says `active`, `connected` and `ended`; the phone says `ended` and `muted`. While the phone rings the page shows the call without its own ring.
  The call screen gets a **Speaker** button, as phone calls start on the earpiece.
- Only incoming calls use the phone's call screen. Calls started in the app run in the page, as before.

**iPhone** (`CallCenter.swift`): starts first thing in `AppDelegate`. Every VoIP push is reported with `reportNewIncomingCall`, also one that says a call is
over, which then ends at once; otherwise iOS stops the app and later its VoIP pushes. The page (`AppWeb`, one web view for the whole app) starts loading while it
rings, even with no window. On Answer the audio session is prepared and CallKit turns it on; the page starts its sound again then.

**Android** (`CallCenter.java`): `CallMessagingService` extends Capacitor's service and replaces it in the manifest; everything but calls goes on to it. Answer on a locked
phone asks for the phone's lock before the app opens, so nobody sees the CRM by picking up. While on the call a `phoneCall` + `microphone` foreground service keeps it
going. On Android 14 and later the person may have to allow full-screen calls: Your account → Notifications shows a button when they haven't, and until
then the call is a banner that rings.

### Releasing version 1.1

1. Apply migration `1511_native_calls` to production **before** the web deploy. It only adds; the deploy before it keeps working.
2. Deploy the web app. Nothing changes for phones with version 1.0.
3. **Xcode**: open the project and check Signing & Capabilities → Background Modes shows **Voice over IP**, **Audio, AirPlay, and Picture in Picture**
   and **Remote notifications** (`Info.plist` has them). Push Notifications stays. The App ID needs nothing new, and the same APNs key sends VoIP pushes: no VoIP certificate.
4. **App Store Connect**, in the review note: "Voice over IP: the app receives voice calls between a business and its agency, shown with CallKit. Audio: the
   call goes on while the phone is locked." CallKit isn't allowed in mainland China: leave China out under Pricing and Availability.
5. **Play Console** → App content:
   - *Full-screen intent*: yes, the app's core function is **making and receiving calls**. Without this Google takes the permission away on Android 14+.
   - *Foreground service permissions*: **Phone call** (keeps an in-app voice call going) and **Microphone** (the person's voice while they use another app).
     Each asks for a short video: ring, answer, go to the home screen, keep talking, hang up from the notification.
   - Data safety doesn't change: calls aren't recorded.
6. TestFlight and Play closed testing first, with the checks below on real phones.

`.github/workflows/mobile.yml` builds both apps, unsigned, on pull requests that change `apps/mobile`. It can't try a call.

### Releasing version 1.2

Apply migration `1550_sale_sound` before the web deploy, then build and upload both apps (no new permissions or review notes). On a real
phone with the sound on, a sale plays the cha-ching; with "Play the cha-ching sound in the phone app" off, the ordinary sound.

### Check on real phones

**First, on an iPhone: lock it, call it, answer from the lock screen without unlocking, and talk.** The sound is WebRTC inside the web view, and iOS may not give an unseen
web view the microphone. The page then asks again once it's on screen, so unlocking and opening the app (its button on the call screen) should connect the call, if the
caller is still waiting. If that isn't good enough, the call itself has to move to native WebRTC, which is much more work.

Then on both, with the caller on a computer:

- Locked, unlocked, app open, app in the background, app swiped away: it rings with the caller's name, once, and one sound at a time.
- Answer in each of those; both sides hear each other. Lock the phone during the call: it goes on.
- Decline: the caller is told at once, and the phone doesn't ring again for a moment.
- The caller gives up: the ringing stops within about 3 seconds and "Missed call" shows. Tap it: the chat opens.
- Answer in a browser while the phone rings: the phone stops.
- Hang up from each side, also from the phone's call screen and the Android notification. Mute from both screens (iPhone). Speaker, a Bluetooth headset.
- An ordinary phone call comes in during the call, and the other way around.
- Signed out: it doesn't ring. After more than an hour closed: Decline still works and the person is still signed in.
- Android 14+: turn full-screen off in the phone's settings: the call shows as a banner, and the button is there in Your account → Notifications.
- A phone still on version 1.0: the ordinary notification with the 28-second ring.
- Voice typing (docs/COMM-HUB.md "Voice typing"): the first tap on a chat's microphone asks for the microphone, the setup runs once, and the words go into the box.
  Refused: it says where to allow it. The iPhone's microphone text in `Info.plist` mentions it from the next build on.
