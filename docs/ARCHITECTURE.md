# Architecture and decisions

This builds on the "GHL-Style Platform: Architecture & Roadmap" document (Nov 2026). That
document's stack stays as the core: **Next.js + TypeScript + Supabase Postgres on Vercel**, an
always-on worker, a background jobs engine and bought-in specialist services. This file records
the choices it left open and the changes agreed since.

**Guiding rule: spend as little as possible until paying users justify it.** Prefer free tiers,
open-source tools we can self-host later, and designs where usage costs land on the client.

**Region:** the database (Supabase) is in Singapore (ap-southeast-1), so the app's functions run there too:
`"regions": ["sin1"]` in `vercel.json` (also set in the Vercel dashboard). A function anywhere else pays a
Pacific round trip (~200 ms) on every query. Don't set `preferredRegion` on a route to anything else.

**Speed:** every database round trip counts, so a page loads its data in one `asUser` transaction with independent
reads in `Promise.all`, and screens that switch often (the Library's tabs and folders) switch in the browser: a small
JSON route plus a client cache, loaded ahead on hover, never a full page request. Long lists are paged (the Library:
100 files, keyset cursor). `apps/e2e/perf/pages.perf.ts` measures pages with the database made far away by
`scripts/perf/latency-proxy.py`; run it before and after a speed change.

**No loading screens in the app.** The sub-account, agency, admin and account areas have no `loading.tsx`. React keeps
a Suspense fallback up for at least 300 ms before it shows the content, so a loading screen made every menu switch take
~360 ms however fast the server was. Without one, a page shows as soon as it arrives, usually in about 100 ms.
`components/nav-feedback.tsx` gives the instant feedback instead: the clicked item lights up at once, and a centred
spinner shows over the old page after 150 ms (a cold start). Don't add a `loading.tsx` there, and don't wrap a whole
page in `<Suspense>`. Every link in the app is an `IntentLink` (`components/intent-link.tsx`, imported as
`import { IntentLink as Link } from "@/components/intent-link"`; `apps/web/test/links-intent-only.test.ts` fails on a
plain `next/link` import): when the pointer rests
on one for 60 ms (or a finger touches it, or it gets keyboard focus), the whole page, data included, is fetched ahead,
so the click usually shows it at once; the router keeps it 30 s (`staleTimes.static`), but only when the page's route
tree is already in hand (see "Menu clicks: one request" below). They don't fetch on sight: a
plain `Link` asks the server about every app link that scrolls into view (about 25 menu items on each page load, one
server request each) and gets only the layout. Each of those requests still runs the account layout and the page's
`generateMetadata` (two or three database transactions): one funnel page used to send 15 of them on load, about 30
transactions for nothing. A link with an explicit `prefetch` is a plain `Link` with that setting (`prefetch={false}` on
CSV downloads fetches nothing, not even on hover). `apps/e2e/perf/scale.perf.ts` measures public pages, app pages and tab switches while one agency
grows to hundreds of client accounts (synthetic data, local).

**Menu clicks: one request.** Before the router can fetch a page ahead it needs the page's route tree, a separate small
request (`/_tree`; no database work). Fetching a page ahead without its tree sends the tree request first and the
page's data only after it arrives; a click in between sends its own request and then waits for that data anyway, so a
tab switch became three requests one after another (about 0.8-1 s instead of 0.5 s at 400 ms latency, measured with
`apps/e2e/perf/menu.perf.ts`). So once a page has landed and the browser is idle, the
sidebar (`components/route-warm.ts`, `useRouteWarmup`) fetches the trees of the page's tabs (`data-warm`, set by
`LinkTabs` and `PillTabs`) and, only if the pointer is in the menu then (someone going from item to item), of the menu
items (`data-nav-item`) nearest it; `IntentLink` fetches a page ahead only when its tree was asked for 0.7-25 s ago, and
pauses the warm-up when the pointer reaches a link (the router runs at most 4 fetches ahead at a time, newest first, so
a running warm-up would keep the hovered page waiting). Otherwise the click is one request, so the first click after
working in the page is never fetched ahead (one request, about 0.5 s at 400 ms latency). Measured at 400 ms latency (`perf/menu-requests.perf.ts`):
a click after a 150 ms rest went from 815 ms and three requests to 482 ms and one; after a 400 ms rest, from 570 ms to
232 ms. Warming is `router.prefetch(path)` (kind auto): on these pages (no partial prerendering) that is the tree
plus the shared layout's shell, never the page's data, so nothing shown later is stale. It costs, per link, the tree and
the account layout's title check (one small query), at most 8 links at a time, one every 120 ms, each at most once
every 25 s; nothing on Save-Data, 2G or a hidden tab. **Don't warm the menu on every landing or when a browser tab is
shown again,** nor when the pointer reaches it (a click soon after waits for the tree on its way: 727 instead of
482 ms after a 150 ms rest): a link is two requests, each with 8-9 KB of cookies and headers that Vercel bills as Fast Origin Transfer
twice (the proxy, then the function). Until Dec 2026 it did that for 16 links: 129,000 requests in 16 days, an
estimated 2.3 of the app's 6.5 GB. Don't raise `staleTimes.static` to keep trees longer: it also
decides how long pages fetched ahead are reused.

**Paused accounts' billing code** (`app/s/[subAccountId]/paused-billing.tsx`: the client plans to pay for and the
agency's pay link) is loaded by the account layout with `await import()` only when the account or its agency is
paused, so `payments.ts` and the gateway clients aren't in every account page's server bundle. Two other paths
brought them in and are kept lazy for the same reason: Next loads every server action a route can reach with each of
its pages, so `settings/billing/actions.ts` imports its core code (`@asr/core/saas-plan-link`) when it runs; and
`client-intake.ts` (behind the layout's onboarding lock) loads `payments.ts` only when a Razorpay key is connected.

**Cold starts.** A fresh server instance spends most of its first request compiling and running the server code it
loads, not in the database. Two things keep that small: `@asr/core` is `"sideEffects": false`, so a page loads only
the core modules it uses, not all ~265 behind the `@asr/core` barrel (keep core modules free of top-level side effects:
no registering into shared state on import); and `@sentry/nextjs` is in `serverExternalPackages`, so Node loads it once
instead of a bundled copy in each server layer. Sentry's build-time instrumentation (`buildTimeInstrumentation`) is
off for the same reason: it bundled another copy of Sentry into the proxy, which runs before every page (~250 ms of a
cold start); the cost is no automatic database or AI call spans in sampled traces. `apps/e2e/perf/cold-start.ts` times the first and second request on a
fresh `next start` (Vercel skips Next's preloading of every route, so measure with it off, as that file says).

`@asr/db` is `"sideEffects": false` too, and `createDatabase` passes no schema to `drizzle()`: a page (and the proxy)
loads only the tables it queries, not all ~34 schema files. Queries use the query builder and `sql`; don't add Drizzle's
relational `db.query.*` API, which would need the whole schema again.

**Verifying the session without waiting.** The proxy and the pages check the access token with `getClaimsFast`
(`lib/supabase/jwks.ts`), which is `auth.getClaims()` with Supabase's public signing keys kept per instance: an old copy
is used while a new one is fetched in the background, and a fresh instance starts from the copy built in at build time
(`SUPABASE_JWKS_BUILT`, next.config.ts). Plain `getClaims()` waits ~350 ms for the keys on each new instance and every
10 minutes after. Use `getClaimsFast` for new code that reads the session.

**Heavy modules stay out of the shell.** Everything `lib/session.ts` and the shell's server actions (the help chat's
`app/support/chat-actions.ts`) import is loaded on every page's first request. Turbopack drops unused modules but not
unused parts of a used one, so importing one small function from a big module loads all of it. Keep those imports to
small modules (`isSupportStaff` lives in `support-staff.ts`, not `kb.ts` with its ~740 KB of help articles), and load
big ones (help chat, doc conversion, exceljs) with `await import("@asr/core/<module>")` inside the action that needs
them. Splitting these off cut ~1.1 MB of server code from every page's cold start.

## Who's who

```
Super admin (platform)       sees and manages every agency; creates agencies at /admin
└── Agency
    ├── Owner                manages the agency, its team and every client account
    ├── Staff                works in every client account; can't manage the agency team
    └── Client account (sub-account), one per client business
        ├── Admin            everything in this client account; can invite its team
        └── Team member      only the modules they're given (e.g. Contacts)
```

- Super admins are rows in `platform_admins` (added in the database, never from the app). In the
  security rules a super admin counts as an owner of every agency.
- People are **added**, not invited: an admin gives an email and a phone, and the person is on the team at once (see
  "Adding people"). Invitation links are only left for super admins, for a client account sold at a checkout, and for when
  someone's account couldn't be made just then. A link works once, expires after 7 days, and only for the email it was
  sent to; only its hash is stored.
- Agency self-signup is off unless `ALLOW_AGENCY_SIGNUP=true`. Without it, plain `/login` has no "Create an account"
  either (`?mode=signup` goes back to `/login`, and the `signUp` action refuses): new accounts start from an
  invitation's `/login` (see "Invitations on /login").

## Decisions

### 1. Logins: Supabase Auth + our own tenancy tables
- Supabase Auth handles sign-in, email confirmation, password reset and (later) 2FA.
- Agencies, sub-accounts, memberships and roles live in **our** tables (`agencies`,
  `agency_members`, `sub_accounts`, `sub_account_members`), not in an auth vendor's
  "organisations" feature. This keeps white-label login on any agency domain possible and
  avoids per-user auth pricing.
- Branded login emails per agency go through our own platform email via Supabase's Send Email
  Hook (Supabase's built-in templates are one set per project). See "Branded sign-in emails" below.

### White-label app domain
- An agency owner sets `branding.appDomain` (e.g. `app.youragency.com`) in Agency settings. One
  agency per hostname (unique index), and a hostname is never also a client's page domain (trigger
  `app_domain_free` on both tables).
- The app is served on any hostname that isn't a client page domain, so nothing changes in the proxy.
  The sign-in page reads the agency's name, logo and colour through `app.resolve_app_domain` (anon).
  Signed-in screens already use the agency's branding.
- HTTPS: with `VERCEL_API_TOKEN`, `VERCEL_PROJECT_ID` (and `VERCEL_TEAM_ID`) the domain is added to
  the Vercel project and checked like client domains (`appDomainStatus`, `appDomainDetail`,
  `appDomainRecords` in branding). Without them the platform owner adds it in the Vercel dashboard.
- Invitations from the agency link to `https://<appDomain>` once its status is `active`, including the new owner's
  invitation after a checkout that sells a client plan (the invite functions return the live domain; 1204).
- Email and password sign-in work on the domain straight away. Email links (magic link, sign-up
  confirmation) and Google sign-in redirect back to the domain, so each domain must be added once
  to Supabase Auth → URL Configuration → Redirect URLs (`https://app.youragency.com/**`).
- Sessions are per domain: people sign in again on the agency's domain.

### Email logos in dark mode
- Every app email (`renderAppEmail` in `packages/core/src/email-layout.ts` and the marketing footer in
  `email-footer.ts`) draws the logo with `emailLogoHtml`. A logo stored in the project's public Storage (`branding` or
  `media`) is shown as its badge, `GET /api/email/logo?p=<bucket>/<path>&v=1` (`email-logo-image.ts`): the logo
  flattened with sharp onto an opaque rounded panel inside the PNG, picked from the logo's brightness (the luminance
  of its visible pixels): white behind a dark logo, dark grey behind a light (white) one; a logo with its own solid
  background (opaque corners) stays as it is. Gmail on Android darkens every colour in the HTML, white panels and
  background images included, but never an image's pixels, so every logo stays readable.
- Mail apps that follow `prefers-color-scheme` show a dark-mode logo instead: the one uploaded, else
  `&t=dark`, an automatic copy of a dark logo with its black and greys turned light (colours kept; a light logo gets
  its badge). The settings pages preview all three (`EmailLogoPreview`), and MCP returns them as `emailLogo`.
  The route reads only files in those buckets of `NEXT_PUBLIC_SUPABASE_URL`, needs no session, and is cached for a
  year (paths are unique per upload; bump `EMAIL_LOGO_BADGE.version` when the look changes). Other logos, or sends
  without `APP_URL`, keep a white rounded panel in the HTML (`bgcolor` plus a white `linear-gradient`).
- The optional uploaded dark-mode logo (a client account's `tax_profiles.logo_url_dark`, an agency's `branding.logoUrlDark`; https
  only) is placed next to it, hidden by default, and `@media (prefers-color-scheme: dark)` (`EMAIL_LOGO_DARK_CSS`)
  hides the light logo and panel and shows it. Mail apps without that media query keep the panel.
- The send path reads a client account's two logos with `app.sub_account_email_logos` (app_service; falls back to
  `app.sub_account_email_logo`), sign-in emails get the agency's from `app.auth_email_agency`'s `logo_url_dark`.
  The client account's Settings page and Agency → Settings upload it; MCP `set_email_logo` / `set_agency_logo`, read with
  `get_brand_kit` / `get_agency_settings`.

### Branded sign-in emails
- Supabase Auth's **Send Email Hook** calls `POST /api/auth/send-email` instead of sending its own
  emails (sign-up confirmation, magic link, password reset, invite, email change, codes, security
  notices). The request is checked against `SEND_EMAIL_HOOK_SECRET` (Standard Webhooks signature,
  5-minute window); anything else gets 401.
- Only a **white-label** agency brands sign-in emails: its own app domain is active (`branding.appDomain` with
  `appDomainStatus` `active`, `app.agency_white_label`), it isn't archived, and it isn't the platform's own agency
  (`agencies.is_platform`, at most one, marked by a super admin on Super admin → the agency → "Mark as platform agency"
  or with the MCP tool `set_platform_agency`; `app.set_platform_agency`, platform admins but not support staff). It must
  also have a **verified default sending domain**. A logo alone no longer brands anything.
- Which agency: when the sign-in started on an agency's active app domain (the email's `redirect_to` host resolves
  through `app.resolve_app_domain`, which ignores pending domains and archived agencies), that agency. Otherwise the one
  white-label agency the person works in (its team or any of its client accounts, `memberships`) or has a pending
  invitation from, through `app.auth_email_agency` (app_service, after the hook's signature was checked). Not white
  label, no verified domain, or more than one white-label agency: ASR Media Pro's email.
- A branded email carries the agency's name, logo and colour with no mention of ASR, comes from `noreply@<its domain>`
  through Amazon SES (without the configuration set, so sign-in links are never rewritten for click tracking), and its
  link opens `/auth/confirm` on `https://<its app domain>`, even when the reset started on the platform's address, so
  the session is set there. The page to land on comes from `redirect_to` only when its host is the platform or a known
  app domain (`authLinkTarget`); the link's host is never taken from the request.
- Everyone else gets the email from `EMAIL_FROM`'s address (noreply@asrmediapro.com) through Resend, with the link on
  `APP_URL` (crm), in the look of the one agency the person works in or was invited by, white label or not
  (`app.auth_email_brand`, app_service: its name, logo, dark-mode logo and colour, the From name is the agency's; the
  app domain's agency when the sign-in started on one; none or several: ASR Media Pro's look). If SES refuses a
  branded email (e.g. while the SES account is in the sandbox), that Resend email is sent instead. Links use
  `token_hash`, so they skip Supabase's own verify page. Code in `packages/core/src/auth-emails.ts` (the emails) and
  `auth-email-sender.ts` (agency, From, sending, `authEmailStatus`).
- Agency → Email sending shows how sign-in emails look now (Look, From, "Links open on" and why) and sends the owner a
  sample ("Send me a test"). MCP:
  `get_agency_email_settings` (domains and sign-in email status), `add_agency_email_domain`,
  `verify_agency_email_domain`, `set_agency_default_email_domain`, `remove_agency_email_domain` and
  `send_test_sign_in_email` (a marked sample whose link doesn't work, to the person's own address unless `to` is given;
  agency owners). Both use the same brand as real delivery: the agency's own domain and app domain when white label
  with SES, else `app.auth_email_brand` for the agency (withService, after the owner check), from the platform's
  address with links on the platform. The card's Look and From say the same (ASR Media Pro's only for an archived
  agency).
- Sign-in links ("Email me a sign-in link", the Intake tab's "Email the form link") are magic links that never
  create an account. Without the hook, Supabase returns the session in the #fragment: `/auth/confirm` sends it on to
  `/auth/link`, which hands the tokens to the server to check and set. See docs/PROJECTS.md "Sign-in links".
- Every email an agency sends carries its own look whenever it has set a logo or colour, with or without its own app
  domain (`agencyEmailBrand`; links keep the right origin: its app domain once live, else the platform's): team
  invitations (agency team, client teams), new client owners from a paid checkout or subscription
  (`app.invitation_email_brand` by the invitation's token, in a savepoint of the payment's transaction), form response
  notices, "Notify team" automation emails (`app.sub_account_email_brands`), onboarding-form alerts and studio review
  requests. No email names "ASR All-in-One": invitations read "<who> has invited you to join <account> at <agency>" or
  "... to join the <agency> team", with "You're receiving this because someone invited you to an account with
  <agency>." Emails that belong to no agency (super admin invites, a new agency's owner, platform notices) are ASR
  Media Pro's.
- Email change with "Secure email change" sends two emails; Supabase's hash names are swapped
  (`token_hash_new` goes to the current address, `token_hash` to the new one).
- Turning it on (platform owner, once): add `SEND_EMAIL_HOOK_SECRET` in Vercel and redeploy first, then
  Supabase → Authentication → Hooks → Send Email → HTTPS, URL `https://crm.asrmediapro.com/api/auth/send-email`,
  with the same secret. Resend must be set up (`RESEND_API_KEY`): while the hook is on, a failed send
  means no sign-in email, and Supabase shows the error to the person. Turning the hook off goes back to
  Supabase's own emails.

### Sign-in codes (email and WhatsApp)
- `/login` (Sign in), top to bottom: **Continue with Google**; then **Email ID** and "Email me a code" (the default
  email sign-in), which turns into the 6-digit code box (resend after a minute, "Different email"); below it, in small
  muted links that stay there on the code step too, **Send a sign-in link** (`?mode=link`) and **Use your password
  instead** (`?method=password`: email + password, with "Forgot password?" inside it); then "New here? Create an
  account" (`?mode=signup`), only with `ALLOW_AGENCY_SIGNUP=true`. Every link keeps `?next=`. With `OTP_WHATSAPP_CHANNEL_ID` set, an Email / WhatsApp choice
  sits above the code form (`?method=whatsapp`, India `+91` picked by default, any country can be chosen).
- A code is 6 random digits (`crypto.randomInt`). Only an HMAC-SHA256 of `<salt>:<code>` is stored, with a random salt
  per code and a server-side secret (`OTP_HASH_SECRET`, else derived from `APP_ENCRYPTION_KEY`) that never reaches the
  database, in `login_otps` (migrations 1478 / 1479; RLS on, no rights for anon or authenticated, only `app_service`
  functions `app.login_otp_issue`, `app.login_otp_pending`, `app.login_otp_verify`). A code lasts 10 minutes, works once,
  is replaced by the next one and locks after 5 wrong tries. Limits: one code a minute and 5 per 15 minutes per address
  or number, 20 per 15 minutes per IP (an HMAC of the first `X-Forwarded-For` address; the IP itself isn't kept).
- An address or number with no account gets a clear error (`NO_LOGIN_ACCOUNT`) and stays on the first step, instead of
  waiting for a code that never comes. It's a deliberate choice for this private CRM, and it does tell a visitor whether
  an address has an account, so the limits above come first and count those requests too (a row is written for every
  send), and the sign-in link (`?mode=link`) counts against the same limits: at most 20 addresses per 15 minutes per IP.
  Asking for a link therefore also replaces an unused code for that address. "Forgot password?" and the member portal
  still answer the same for everyone. The code is sent after the reply (`after()`). Rows older than a day are deleted on the next send.
- Email codes go out as a branded sign-in email (`email_action_type` `login_code` through `deliverAuthEmails`): the
  agency's look and sending domain on its own app domain, exactly like the other sign-in emails.
- WhatsApp codes are **off until `OTP_WHATSAPP_CHANNEL_ID` is set** to a connected Cloud API channel's id (a UUID;
  there is no default). While it's unset or not a UUID, `/login` shows no WhatsApp choice (`?method=whatsapp` shows the
  email code form), My profile says nothing about WhatsApp sign-in, and the server refuses every WhatsApp
  code step (`loginIdentifier`, and `issueLoginCode` / `checkLoginCode` / `sendWhatsAppOtp` in core). Once set, codes go
  out with the Authentication template `OTP_WHATSAPP_TEMPLATE_NAME` (default `asr_login_otp`) in
  `OTP_WHATSAPP_TEMPLATE_LANG` (default `en`); `OTP_WHATSAPP_COPY_BUTTON=false` for a template without a "Copy code"
  button. The code fills the body's `{{1}}` and the button (Meta's URL-type button at index 0). Set it only once the
  number is on a verified WABA with the template approved: until then WhatsApp sends fail (logged as "sign-in code not
  sent").
- An agency can use its own number instead: see "An agency's own WhatsApp number for codes".
- The same switch, number and template also send the member portal's WhatsApp codes, for every account
  (docs/COURSES.md "WhatsApp codes"), kept apart from these in `portal_login_otps`.
- A person's sign-in WhatsApp number comes from their invitation or signup (see "Phone numbers on invitations"), or
  they save it themselves. There is **one phone number**, under My profile → Profile next to the email: saving it writes
  their phone for the team (`user_preferences.prefs.phone`, where "Notify team" sends) and their sign-in number
  (`login_phones`, one person per number, E.164 via `normalizePhone`) together (`app.save_my_phone`, migration 1534).
  A new number replaces the old one, which stops signing them in; an empty one removes both. A number another account
  signs in with is refused and nothing changes, except one they already had for their team: that stays theirs for
  notifications only, and the page says so. No code is sent to check it, as on open signup: the person vouches for their
  own number. Where only one of the two was saved, or they differ, the page shows the sign-in number first and says what
  Save will do. Only the person changes it: not during "Log in as", not an admin (who can change only the team's number),
  and not an AI app (`update_my_profile` refuses it once a number signs them in).
- A right code opens a normal Supabase session: the server asks Supabase Auth for a one-time magic-link token for that
  account (admin `generate_link` type `magiclink` with `SUPABASE_SECRET_KEY`; nothing is sent) and verifies it at once
  with the person's own server client (`verifyOtp`), which sets the session cookies. People with two-step sign-in then
  go to `/auth/mfa`, as after a password. Without `SUPABASE_SECRET_KEY` the code tabs say to sign in with a password.
- App reviewers (Apple, Google Play) can't read our inbox: with both `APP_REVIEW_DEMO_EMAIL` and a 6-digit
  `APP_REVIEW_DEMO_OTP` set, that one email's sign-in code is always that code and no email is sent, under the same limits,
  expiry and single use. `app.app_review_account_ok` refuses it for platform staff and anyone on an agency's team, so it
  only ever opens a client account's login. Off when either is unset (docs/MOBILE-APP.md "The reviewers' demo account").
- In the ASR CRM phone app `/login` has no Google button, sign-in links or open signup (docs/MOBILE-APP.md "Signing in").
- The member portal has its own sign-in codes for members, apart from these (docs/COURSES.md "Signing in").
- Code: `packages/core/src/login-otp.ts`, `apps/web/src/lib/login-codes.ts`, `apps/web/src/app/login/code-actions.ts`
  and `code-sign-in.tsx`, `apps/web/src/app/account/security/login-phone.tsx`.

### An agency's own WhatsApp number for codes
An agency can send WhatsApp sign-in codes from its own number: on its own app address (`/login`) and
in every client account's member portals (`/learn/…` and portal domains). Agency settings → **WhatsApp OTP**; table
`agency_otp_senders` (migration 1529, one row per agency), `packages/core/src/agency-otp.ts` (routing, template) and
`agency-otp-connect.ts` (connecting), `apps/web/src/lib/whatsapp-otp.ts` (which agency a request is for).

- **Routing** (`sendRoutedOtp`): the agency comes from the request's host (`appDomainBrand`) or the portal's account
  (`sub_accounts.agency_id`). Its number is used only while it's connected **and** its template is `APPROVED`. Otherwise,
  and when Meta refuses that send, the platform's (`OTP_WHATSAPP_CHANNEL_ID`) sends the code; the reason shows on the card.
  The app's main address always uses the platform's.
- On an agency's own address its number is used only for people who work in that agency and nowhere else, never platform
  staff (`app.agency_otp_user_ok`): an agency's number never carries a code that opens another agency.
- WhatsApp codes are offered where a number can send them: everywhere with the platform's on, else only on the address and
  portals of agencies whose own number is ready (`whatsAppOtpAvailable`).
- **Who**: agency owners and admins (`team.manage`, section `whatsapp_otp`), and platform staff on a support or owner
  visit. Admins see only this card on the Agency settings page.
- **Connecting**: with Facebook (Embedded Signup, on the platform's own address only: Meta allows its window per domain);
  by picking the WhatsApp (API) number of one of the agency's client accounts (its token stays on that channel, and
  disconnecting it there ends this too); or with the agency's own Meta app's WhatsApp Business Account ID, phone number ID
  and access token, checked with Meta. Tokens are sealed like a channel's (`encryptSecret`), have no column grant and
  come back only through `app.agency_otp_sender` (`app_service`).
- Numbers also used in the WhatsApp Business app (coexistence) are refused: every code would show on that phone. One
  number can't serve two agencies through Embedded Signup.
- **Template**: `login_code_otp` (then `_2` … `_5` when Meta won't take the name again), `AUTHENTICATION`, `en_US`, a 10
  minute expiry and a "Copy code" button. An approved one already on the account (`asr_login_otp` too) is used as it is.
  Its status comes from **Refresh status**, Meta's webhook, and the jobs tick (`runAgencyOtpChecks`: every 30 minutes
  while in review, daily after that).
- **Webhooks**: ASR's app webhook covers numbers connected with Facebook; a picked number connected by hand uses its
  channel's own webhook, which can speak only for that channel. Delivery statuses are logged as `whatsapp message status`
  with the agencies in `otpAgencies`. A number on an agency's own Meta app sends its statuses to that app, not here.
- **Send test OTP** sends a made-up code from the agency's number only, once every 30 seconds.

### Invitations on /login
- An invitation link opened signed out goes to `/login?next=/invite/<token>` (or `/admin/join/<token>` for super
  admins). The server looks the pending invitation up from the token in `next` (`app.login_invitation(kind, token)`,
  `app_service` only, migration 1485: the invited email and the agency or client account's name; nothing for an
  unknown, used, cancelled or expired link, which `/login` then says).
- `/login` then reads **Accept your invitation** ("Sign in with Google or get a one-time code sent to <email> to join
  <place>."), with the invited email prefilled and read-only, and three ways in, all for that email: **Continue with
  Google** (keeps `next`; the invitation page still checks that Google's email is the invited one); **Email me a code**;
  and, in the muted links, **Use your password instead** and **Create a password instead** (`?mode=signup`, name +
  password, the email locked). WhatsApp codes and "Send a sign-in link" aren't offered there.
- The server takes no other email: `sendLoginCodeAction` / `verifyLoginCodeAction`, `signIn` and `signUp` look the
  invitation up again from `next` and refuse any other address.
- An invitation's code (`purpose` `invite`, email only): `app.login_otp_issue` records it only for the pending
  invitation's own email (given the link's kind and token), and it is sent whether or not that email has an account.
  `app.login_otp_verify` accepts it only while the invitation is still pending; a right code for an email with no
  account yet answers `ok` with no user, and the server then makes the account for exactly that email, already
  confirmed (Supabase Auth admin `POST /auth/v1/admin/users` with `email_confirm: true` and `SUPABASE_SECRET_KEY`,
  `ensureInvitedAccount`), opens the session the same way (magic-link token + `verifyOtp`) and goes on to the
  invitation's place, which they're on by then (see "Invitations not accepted yet"; super admins still accept). A plain
  `/login` code (`purpose` `login`) makes an account only for an email or phone with an open team invitation.

### Adding people
Nobody accepts an invitation (migration 1534). For a new client account's owner, someone on a client account's team, on an
agency's team, or a new agency's owner (`activateAdded` in `packages/core/src/instant-accounts.ts`; the app through
`apps/web/src/lib/add-to-team.ts`, MCP through `lib/mcp/add-to-team.ts`):

1. The admin's own write makes an `invitations` row as before, so the same RLS, role, plan-limit and module checks apply.
   Someone already on that team is refused; their role changes in the list.
2. `ensureInvitedAccount` makes the Supabase account for that email, confirmed, or finds the one it has.
3. `app.activate_invitation` (as the admin who made the row, within 15 minutes) puts the person on the team with the
   invitation's role and marks it accepted.
4. `app.finish_added_user` (`app_service`) fills in their name when they have none, and handles the phone (below).
5. The welcome email: a link to `/login` and the iPhone app. It never says a password was set.

If the account can't be made (Supabase down, no server key), or the email is a member portal's login, the invitation stays
and the link is emailed and shown, as before.

**Who confirmed what.** The admin typed the email and the phone; the person confirmed neither. The email is safe: only its
owner gets the code. The phone isn't, because whoever holds a sign-in number can sign in as that person. So it becomes the
sign-in number only of an account that was never signed in to and is on no other team (`app.save_typed_phone`). Someone who
uses ASR CRM already confirms it themselves in My profile. A number another account signs in with stays there: the person
is added without it and the admin is told. Being added also takes no consent, so "Log in as" doesn't open people who work
in another agency too (docs/HIERARCHY.md "Log in as").

### Invitations not accepted yet
People invited before this get in without their link (`packages/core/src/open-invitations.ts`; `app_service`, migration 1534):

- **On /login.** Before a code or sign-in link goes out, the email (or, for WhatsApp, the phone on the invitation) is looked
  up among open invitations (`app.open_invitation_email`), after which the account is made and put on its teams. After any
  sign-in (code, password, Google, link) and on the home page, `joinInvitedTeams` does the same for the session's email.
  A failure is logged and never stops the sign-in.
- **All at once.** Super admins have **Pending invitations** on `/admin`: it goes through everyone (five at a time, up to 20
  seconds a click), emails nobody, and can be run again. People whose link is past its 7 days are included only when ticked.
- `app.activate_open_invitations` puts the account on every team it has an open invitation to, newest first, keeps the role of
  someone already there, and leaves cancelled invitations alone. An expired one isn't used at sign-in.
- The old link opens the account once used (signed out, `/login` says they're already on the team).
- Super admin invitations are never used this way: those are accepted by hand.

### Phone numbers on invitations
Everyone who is invited or signs up gives a phone number with the email, so they can sign in with a WhatsApp code from
the start (migration 1527).

- Required, in the app, the core schemas (`invitePhone` in `packages/core/src/invite-phone.ts`) and the MCP tools:
  agency team, client account team, a new agency's owner, super admins, and open signup with email and password. A new
  client account may still have no owner yet, but its owner's email and phone go together (`onboardInput`, and the
  10-argument `app.onboard_client`). The country box starts at India; numbers are stored as E.164.
- `invitations.phone` and `platform_admin_invites.phone` are nullable: invitations made before this have none, and a
  checkout may not have one. Their `check_phone` trigger (`app.check_invitation_phone`) leaves off a number another account
  signs in with, or one on another open invitation of either kind, and refuses it on super admin invitations and renewals. The same person (same email) may keep one number
  across invitations. Renewing an invitation keeps its phone; an expired one is checked again first.
- The number becomes the person's `login_phones` row, and `user_preferences.prefs.phone` when that's empty, when they
  accept (`app.accept_invitation`, `app.accept_platform_invite`), or already when a right invitation code makes their
  account (`app.save_invited_login_phone`, `app_service`). It never replaces a sign-in number they have, is left out if
  someone else saved it meanwhile (accepting still works), and isn't saved during "Log in as".
- People added at once: see "Adding people" for when the number is linked. What follows is for accepted invitations.
- The inviter typed the number and no code was sent to it. Whoever holds that phone can sign in as the person once they
  accept, so the invitation page shows the number and what it's for before they do (`app.invitation_sign_in_phone`,
  only to the invited person). They change or remove it in My profile.
- Someone added as super admin who already has a team account accepts nothing: the number goes only to their profile's
  phone (if empty), and signs them in once they confirm it themselves.
- Open signup saves the number at once when Supabase opens a session. When the email has to be confirmed first, the
  number travels signed (2 days) in the confirmation link and `/auth/signup-phone` saves it for that email's session
  (`app.save_signup_login_phone`). Continue with Google asks for no phone.
- After a checkout that sells a client plan, the order's or subscription's `customer.phone` goes on the owner's
  invitation. One that isn't a valid number, or is someone else's, is left off and the invitation still goes out.

### Changing your sign-in email
- People change only their own sign-in email: My profile (and Sign-in & security) → "Change email" → the new address →
  "Send confirmation link". It calls Supabase's `auth.updateUser({ email })` with the person's own session, so Supabase
  sends the confirmation through the Send Email Hook above (same brand as every other sign-in email; with "Secure email
  change" on, one link to the current address and one to the new one). There is no admin-forced change of someone else's
  email anywhere (app or MCP).
- Before asking Supabase, `app.email_change_taken` (as the person) refuses an address another user has: "Another account
  already uses that email. Pick a different address." Supabase's own `email_exists` maps to the same message.
- Until it's confirmed the page shows "Confirmation sent to <new>" with **Resend** (`auth.resend` type `email_change`,
  once a minute) and **Cancel change** (`app.cancel_email_change()`: clears the person's own `auth.users.email_change*`
  and its one-time tokens). The pending address comes from `app.my_pending_email_change()`. Neither works while
  "Log in as" someone (`app.impersonator_id()`).
- The link opens `/auth/confirm?token_hash=…&type=email_change`: the first of two links comes back with
  `?email=half` ("open the other link"), the last with a session and `?email=confirmed`; a used or expired link goes to
  `/login?error=email_change`. The user id never changes, so every agency / client account membership, role and record
  stays. `sync_profile_email` copies the new address to `profiles` (team lists read it from there), and the
  `on_email_change` trigger on `auth.users` (migration 1427) moves the person's open invitations and open super admin
  invites to the new address and writes `audit_log` entries `email_change_requested`, `email_change_cancelled` and
  `email_change_confirmed` (metadata `{from, to}`; one per agency team / client account the person is in, so each
  Activity log shows it). That trigger never blocks the change itself (errors become warnings).
- MCP: `request_email_change` (`new_email`) has no Supabase session, so after the same checks it asks GoTrue's admin
  `generate_link` (types `email_change_current` and `email_change_new`, `SUPABASE_SECRET_KEY`, only for the signed-in
  person's own account) for the two tokens without sending anything, then sends both emails itself through the same
  branded delivery as the hook (`apps/web/src/lib/auth-email-delivery.ts`). It is refused unless Supabase's "Secure
  email change" is on, so an access key alone can't move someone's sign-in: the current inbox has to confirm too.
  `cancel_email_change` cancels; `get_my_profile` returns `pendingEmail`. Code: `packages/core/src/email-change.ts`.
- A session signed out elsewhere: the app checks sign-in with `getClaims()` (the access token, verified locally), so a
  window whose session Supabase already ended still looks signed in until the token runs out, but GoTrue refuses
  `updateUser` / `resend` with 403 `session_not_found`. The email change and password actions catch that
  (`isSessionEnded`), clear this browser's session and go to `/login?error=session_ended&next=…` ("You were signed out
  …"). Any other unknown Supabase error shows its own message and code in brackets. **Sign out** (`/auth/signout`) ends
  this browser's session only (`scope: "local"`); Supabase's default ("global") ended every window the person had, which
  is how a sign-out to try an invitation as someone else broke the email change in the window still open (Dec 2026).
  "Sign out other devices" (`scope: "others"`) on Sign-in & security is the way to end the rest.
### My profile
- Everything that belongs to the person rather than to a business is one page, `/account` (`apps/web/src/app/account/`),
  opened from **My profile** in the user menu at the bottom of the sidebar. Its layout draws the app frame once with a
  section list (left on a computer, a sideways row on a phone): **Profile** (`/account`: name in `profiles.full_name`,
  phone and time zone in the person's `user_preferences.prefs`; `packages/core/src/my-profile.ts`), **Email**
  (`/account/email`: the email signature, and the email channels connected in the accounts whose Conversations they
  can open, read under RLS, each linking to that account's Conversations → Channels), **Calendar**, **Notifications**,
  **Sign-in & security** (password, two-step sign-in, "Sign out other devices" with Supabase's `signOut({ scope:
  "others" })`; refused while viewing as someone else) and **Connected AI apps**.
- The user menu itself is short: name and email, My profile, All workspaces / All accounts, Super admin, Help (the
  current workspace's help, else their agency's or first account's), Install app, Theme, Sign out.
- Business-wide setup (sending domains, mailboxes, WhatsApp, payments, team) stays in each account's Settings.
- People who work for one agency see its white-label name and colours here too (`homeAgency()`,
  `apps/web/src/lib/app-brand.ts`). The old `/account/signature` redirects to `/account/email`.
- The agency or client account last open in this browser (cookie `asr_last_ws`, its path only, written by
  `RememberWorkspace` in `AppShell`) is first in My profile's menu as "Back to <name>", when it's still one of theirs.

### Menus
- **Client account sidebar** (`apps/web/src/app/s/[subAccountId]/layout.tsx`): Dashboard, then Customers, Sites,
  Campaigns, Sell & teach and Workspace (Project Studio, Library, Reporting), each in one fixed order for every account
  (`NAV_GROUPS`), then locked modules, the agency's custom links and Manage: one **Settings** item (lit on every
  settings tab) and Activity. Settings has tabs (`account-settings-tabs.tsx`): Account, Brand and GST (views of
  `/profile?tab=`), Email, AI, Custom values and Team. Help is in the help chat and the user menu.
- **Agency sidebar**: day-to-day work, Sell & deliver, Insights, Team, Support (Tickets, Support access, Help) and
  Settings (with AI settings, only for people who can open it, next to AI spend).
- **Super admin** (`home-sections.ts`): Agencies, Revenue and GST invoices (platform owner), then Support inbox,
  Support team, Help chat AI and Help articles; the title stays "Super admin" on every page outside a workspace.
- **Help chat**: one panel in the app frame (`SupportChat`), opened by the sidebar's "Ask for help" button (a window
  event that also closes the phone menu); full screen on a phone, and it says who replies (ASR support for agency
  people, "the <agency> team" for a client account's own people).

### Brand colour in light and dark mode
- `AppShell` writes the agency's colour on `:root` as `--brand-light` / `--brand-dark` plus the text colour on each
  (`brandTones` in `packages/core/src/branding.ts`); `globals.css` (`:root:has([data-brand])`) picks the pair for the
  theme, so dialogs and the help chat (rendered outside the frame) use it too. In dark mode a colour that almost vanishes
  on the dark sidebar (under 3:1, e.g. #333333) is lightened until it reads (4.5:1), with dark text on it.
- Text on a brand fill uses `text-on-brand`, never `text-white`. Disabled main buttons are flat grey.
- The sidebar logo: the dark-mode logo (Agency settings) in dark mode when there is one, else the logo on a white tile.

### Brand colour in light and dark mode
- `AppShell` writes the agency's colour on `:root` as `--brand-light` / `--brand-dark` plus the text colour on each
  (`brandTones` in `packages/core/src/branding.ts`); `globals.css` (`:root:has([data-brand])`) picks the pair for the
  theme, so dialogs and the help chat (rendered outside the frame) use it too. In dark mode a colour that almost vanishes
  on the dark sidebar (under 3:1, e.g. #333333) is lightened until it reads (4.5:1), with dark text on it.
- Text on a brand fill uses `text-on-brand`, never `text-white`. Disabled main buttons are flat grey.
- The sidebar logo: the dark-mode logo (Agency settings) in dark mode when there is one, else the logo on a white tile.

### Two-step sign-in
- Opt-in per person: **My profile → Sign-in & security** (`/account/security`) adds an authenticator app
  (Supabase Auth MFA, TOTP: QR code or key, then a first code). Several devices can be added.
  Supabase keeps the secret; we never see or store it. Nothing changes for people who don't add one.
- Every page, server action and API route that shows or changes account data checks it through `requireRealUser()`
  (`apps/web/src/lib/session.ts`, which `requireUser`, `asUser` and the other helpers go through), next to the
  database: when the session is password-level (`aal` claim not `aal2`), it asks `app.mfa_required()` (reads
  `auth.mfa_factors` for the caller, so an edited session cookie can't hide a factor) and sends people who have one
  to `/auth/mfa`. Sessions of people without a factor are remembered for a minute per server instance (per session,
  so a new sign-in right after adding an authenticator still asks). Password sign-in goes straight to the code page,
  keeping `next` (e.g. an AI app's OAuth consent), when the new session needs one. `/auth/*` and `/login` don't use
  these helpers (code page, sign-out, links). The proxy used to make this check, but it runs at the edge near each
  visitor, so it cost a database round trip to Singapore on most clicks.
- The code page confirms with `challengeAndVerify`; the session becomes `aal2`. A password reset that
  Supabase refuses at `aal1` sends the person to the code page first.
- Not covered: the MCP endpoint and webhooks (their own keys and tokens), and Supabase's own APIs with a
  stolen password-level token (Storage uploads); the app's pages and actions are.
- Lost every device: ASR support removes the factor in Supabase (Authentication → Users → the person →
  MFA factors) after checking it's them. TOTP is on by default in Supabase projects; if a project has it
  off, setup shows "Couldn't start two-step sign-in".

### 2. Data access: Drizzle + row-level security on every query
- `packages/db` holds the Drizzle schema and migrations.
- Every user-facing query runs inside `withUser(db, claims, fn)`: it sets the verified JWT
  claims and switches to the `authenticated` role, so Postgres row-level security applies
  exactly as it would through Supabase's own API. In the web app this is `asUser(fn)`.
- Every tenant table carries `agency_id` + `sub_account_id`, tied by a composite foreign key to
  `sub_accounts(id, agency_id)`, so the two can never disagree.
- Permission rules live in `packages/db/migrations/0001_rls.sql` and are covered by tests in
  `packages/db/test/rls.test.ts`. The audit log is written by database triggers.
- The browser never holds a master key. Superuser/service connections are only for
  migrations and trusted background jobs.
- The web app connects as a dedicated `app_server` database login that has no table
  privileges of its own and can only switch into `authenticated`. A query that skipped
  `withUser` would fail instead of seeing everything. Rotate its password with
  `ALTER ROLE app_server PASSWORD '...'` and update `DATABASE_URL` in Vercel.

#### API roles' table rights
Supabase's default privileges give `anon` and `authenticated` every right on each new public table; RLS decides which
rows they read and write. TRUNCATE skips RLS, so migration 1155 takes it away from both roles on every public table and
in `postgres`'s default privileges for new ones; `service_role` keeps it. `packages/db/test/table-grants.test.ts` fails
if a table gives it back.

#### Performance
RLS policies call their helpers (`app.has_module`, `app.can`, `app.contact_in_scope`, ...) once per row, so those helpers
have to be cheap. Keep these rules when adding or changing one (migration 0274):
- **Write policy helpers in plpgsql**, not `LANGUAGE sql`. A `LANGUAGE sql` function with `SET search_path` is never
  inlined, and Postgres re-plans every SQL helper it calls on every call. plpgsql keeps its plans for the whole session.
  On 800 contacts this was the difference between 1.2 s and 0.1 s.
- **Prefer set-based queries for lists.** Menus get `app.my_permissions` and `app.sub_account_feature_states`, which read
  memberships, grants and feature states once instead of calling `app.can` for every key.
- **The four hot helpers remember their answers for one statement** (migration 0280): `app.can`, `app.has_module`,
  `app.platform_sub_access` and `app.data_scope` keep each result in the transaction-local setting `app.access_memo`,
  keyed by statement start and `auth.uid()`, so a 500-row list works each check out once instead of 500 times. The rules
  themselves live in the `*_uncached` copies: change those, never the wrappers. A write to any table the rules read
  clears the memo (`_access_memo_reset` triggers). If a new rule reads another table, add the same two triggers to it.
- **Write `(SELECT auth.uid())` in policies** so it is evaluated once per statement, not once per row.
- **Row-level security at scale** (migration 1533; an account with 17,000 contacts and 91,000 enrollments). Even with the
  memo above, a check per row costs about 10 µs, so counting 91,000 rows took a quarter of a second for the check alone. The policies of
  the big tables (contacts, conversations, messages, opportunities, appointments, orders, and the courses and community
  tables) now start with `CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('contacts', true))::uuid[]) THEN true
  ELSE <the usual check> END`. The function names no column, so Postgres runs it once per query (an InitPlan);
  `(SELECT app.data_scope(sub_account_id))` depends on the row and runs for every one. It returns the accounts where the module
  is open to the person and, with `true`, where they see every record (data scope "all" or support access), so people with
  "team" or "assigned" keep the check per record. `CASE`, not `OR`: Postgres may run both sides of an `OR`.
  - It looks at up to 3 accounts the person belongs to directly, and at the account whose page they're on: `withUser`'s
    `pageAccount` (`app.page_account`), which `asUser` takes from the address and the MCP tools from `sub_account_id`. That is only a
    hint: each account passes `app.has_module` / `app.data_scope` as before, so a wrong one opens nothing and is only slower.
  - A new policy on a big table uses the same form. `packages/core/test/scale-reads.test.ts` compares every person and table with
    the rules from before, with and without the hint; add the table to its `RULES`.
- **Don't use `FOR ALL` for a write rule next to a `SELECT` policy**: it runs on reads too, for every row the select policy
  refuses or doesn't settle first. Write insert, update and delete policies (1533 split those of courses, modules, lessons and communities).
- **Count per account, not per row.** A list's numbers come from one grouped query each, joined to the list, never from a
  subquery per row (`learningOverview`, `listCourses`, `listPortalMembers`). `least()` skips nulls: use `filter (where total > 0)` for an average share.
- **Check behaviour with the differential test** when rewriting a helper: `packages/core/test/access-functions.test.ts`
  compares the helpers with the 0273 versions in `packages/core/test/access-fns-0273.sql` for every person, place, key and
  record.
- Pages load their access context in one query (`getSubAccountAccess`, `getAgencyAccess`, `loadShellData`). postgres.js
  doesn't pipeline statements behind the transaction pooler, so cut the number of statements rather than wrapping them in
  `Promise.all`.
- **One round trip per query, after its first run.** Without prepared statements, postgres.js asked the server for a
  query's parameter types (Describe) before every run with parameters: two round trips each. Our patch
  (`patches/postgres@3.4.9.patch`) remembers the answer per query text in each client, so later runs send the types with
  the query and take one. If a column's type changes while the app runs, a query using it can fail once before it asks
  again (migrations are additive, so this should not happen). When upgrading postgres.js, port the patch or drop it.
- **No type lookup on each new connection.** postgres.js read the server's array types (a `pg_type` query) before the
  first query of every connection, and a connection closes after a while unused, so a click after a pause paid one more round
  trip. The same patch reads them once per pool and again after 10 minutes (for types added since);
  `packages/db/test/connect-types.test.ts` counts the lookups.
- **Generic plans for the access helpers.** PL/pgSQL keeps each query's plan, but by default it re-plans a query with
  parameters on every call when it guesses a custom plan is better. The permission and access helpers
  (`app.my_permissions`, `app.sub_account_feature_states`, the `*_uncached` checks and the membership checks) are set to
  `plan_cache_mode = force_generic_plan` (migration 1008), so they plan once per connection: every page's access check
  went from about 8 ms to 4.5 ms in production. A `CREATE OR REPLACE` of one of them must repeat that `SET`
  (`packages/db/test/access-plans.test.ts` fails otherwise).
- **Warm pooler connections.** "Once per connection" still costs the first page on each new server connection: Postgres
  loads the tables' and functions' details and plans the helpers again (the account lookup took 95-115 ms there instead
  of 3.7 ms). So every 5 minutes the jobs tick runs `warmPoolerConnections` (`packages/core/src/db-warm.ts`):
  `DB_WARM_CONNECTIONS` (default 2, 0–10, 0 turns it off, never more than the instance's own pool) transactions held open
  at once on that pool, each running the account lookup and the access helpers as `authenticated` with the nil id. That
  id is no one, so it reads nothing (`packages/core/test/db-warm.test.ts`). It was 6 new connections every minute: in
  December 2026 that alone was 20–25% of a small database's time, and its account lookup topped the slow query list.
- **Time limits** (`defaultLimits` in `packages/db/src/client.ts`, set in the same statement as the claims and role): a
  statement stops after 30 s for signed-in people, 10 s for visitors and 55 s for trusted server steps, and a transaction
  nobody is using ends after 60 s (`DB_STATEMENT_TIMEOUT_MS`, `DB_ANON_STATEMENT_TIMEOUT_MS`,
  `DB_SERVICE_STATEMENT_TIMEOUT_MS`, `DB_IDLE_TX_TIMEOUT_MS`; 1000–120000). Without them a page nobody waits for any more
  kept one of the few server connections for up to 2 minutes. So never call an outside service inside a transaction.
  The app's login has 60 s for both as a backstop (migration 1507).
- **When the database is busy.** Connecting gives up after 10 s, and Supabase's pooler answers `ECHECKOUTTIMEOUT` when it
  has no connection to give. The patched driver (`patches/postgres@3.4.9.patch`) turns both into an error for the query
  that waited: it used to throw outside any request (an "unhandled rejection", which ends the server instance) or
  reconnect for ever. `isDatabaseBusy(error)` knows them. Routes wrapped in `busyAs503` (the tick, MCP, incoming calls) and
  `/api/health` answer 503 with `Retry-After`; the proxy shows a small "try again" page (503) when it can't tell whose
  domain an address is on, instead of sending the visitor to the app's sign-in; a page that fails while rendering
  shows `global-error.tsx`'s "busy" text with a button that loads it again (Next.js answers those with status 500, which
  a page can't change). `packages/db/test/busy-pooler.test.ts`, `apps/web/test/database-busy.test.ts`.
- **The sign-in page and the database.** `/login` asks the database nothing on the app's own address, preview addresses and
  the pages host (`appDomainBrand` in `apps/web/src/lib/app-domain.ts`). On an agency's own domain its look is kept for
  5 minutes across requests (tag `app-domain-brand`, cleared when an agency changes its name, colour, logo or domain),
  and after 2 s without an answer the page opens with the standard look. The proxy finds a client domain's account from the
  same edge-cached answer the public pages use (`/api/site-route`), then the database. The proxy is built with `APP_URL`
  and `APP_HOSTNAMES`, so they must stay in `turbo.json`'s build `env`: without them the app's own address was looked up
  as if it were a client's domain.
- **Scanners get a 404 before anything else** (`apps/web/src/lib/bot-probe.ts`): `/wp-login.php`, `/xmlrpc.php`, `/.env` and
  the like, on every host. WordPress folders a moved site may still redirect (`/wp-content/...`) only on the app's own.
- **Each transaction sets its claims and role in one statement**: `withUser`, `withAnon` and `withService` use
  `set_config('role', ..., true)`, which is `SET LOCAL ROLE` (same permission check: only logins granted `app_service` can
  use it; `packages/db/test/role-helpers.test.ts`).
- **Start a page's data before its access check** with `startLoading(asUser(...))` and await it after `requireModule` /
  `requireAgency`. RLS applies to the early load and nothing renders before the check passes, so the page no longer waits
  for the check and then for its data. Work that writes, or that the check decides (a manager-only list), stays after it.
  A cheap read-only list the check only filters may start early and be dropped afterwards (the page editor loads its
  calendar picker with the forms, and shows it only to people who may see calendars).
- **Heavy independent queries go in separate `asUser` calls** in one `Promise.all`: each transaction has its own
  connection (the pool holds 3), so they run side by side in the database. Inside one transaction run queries one by one
  (`oneByOne` from `@asr/core`, or plain `await`s): `Promise.all` there was measured slower (the /admin pages took 100-140 ms
  instead of 65-70 ms), as statements sent together on one connection wait on TCP delayed acks.
- **Database connections are few: 200 pooler clients for the whole platform** (Supabase's pooler on this plan), and
  every server instance holds up to 3 (`DB_POOL_MAX`, 1–10; it was 5 until a load test of 50 pages filled the pooler with
  about 40 instances). A burst of visitors starts many instances, so public pages must not need the
  database per visit: they come from the edge cache, and the proxy routes them from edge-cached answers
  (`/api/site-route`, `/api/page-route`). Connections close after 2 minutes unused (`idle_timeout`; `DB_IDLE_TIMEOUT`,
  5–600 s) so a burst's instances give theirs back. It was 20 s, but most clicks in the app come after a longer pause
  (reading the page), so each opened a new pooler connection first (TLS, sign-in, often a hop between pooler nodes):
  about 4,400 in 20 hours. `apps/e2e/perf` and the live burst test (`scripts/perf/live-load.mjs`, test pages only) check this.
- **Distinct values from a big table: walk an index.** RLS checks every row a query reads, so "everyone who appears in
  the log" read the whole log (`listAuditPeople`: 80 ms on 3,000 rows, growing with it). A recursive skip scan asks an
  index for the next value after the last one, reading about one row per value (indexes from migration 0281).
- **Totals per row in one pass.** A list with several totals over the same child rows (sales and revenue per product)
  uses one `left join lateral (...)` instead of one subquery per total, because RLS checks each child row every time it
  is read. Index the foreign key those totals use (`orders_product_idx`, migration 0278).
- **Pickers don't need totals.** Dropdowns use the light lists in `packages/core/src/choices.ts` (same rows and order as the
  full lists, id and name only); `packages/core/test/page-loads.test.ts` checks they match for every kind of person.
- **Super-admin pages** use `asSuperAdmin(fn)`: the admin check and the page's queries in one transaction, 404 otherwise.

### 3. Background jobs and automations: our state, Trigger.dev as the runner
- GHL-style automations keep thousands of contacts "waiting 2 days" at once. Engines that bill
  per step get expensive at that volume, so **each contact's position in a workflow is stored
  in our Postgres tables** (`workflow_enrollments` etc., Phase 3). That also lets the UI answer
  "who is on step 3?" and keeps the engine replaceable.
- **Runner (built in Phase 3):** instead of a paid job service, Supabase's `pg_cron` calls
  `/api/jobs/tick` every minute through `pg_net` (job `asr-automations-tick`). The request carries
  `Authorization: Bearer $CRON_SECRET` and Vercel's automation-bypass header; both secrets live in
  Supabase Vault (`asr_cron_secret`, `asr_vercel_bypass`) and in Vercel (`CRON_SECRET`). The tick
  claims due enrollments with `FOR UPDATE SKIP LOCKED` and a 5-minute lock, so overlapping runs
  never do the same step twice. Trigger.dev remains an option if volume ever needs it.
- **Several automation runs at once** (`runDueWorkflows`, `packages/core/src/workflow-runner.ts`, migration 1530):
  - *Claiming:* `app.claim_workflow_runs` takes up to 50 due runs and sets their `locked_until`, which only the runner
    clears (`app.release_workflow_runs`). `next_run_at` says when a run is due, not whether it's free: a step or a reached
    goal sets it to now in the middle of a run. A run whose server died is free again after 5 minutes.
  - *Working:* 8 runs at a time (`WORKFLOW_CONCURRENCY`, 1–10). One contact's runs go one after another. A QR-linked
    number sends one message at a time, a client's own mail server two. Steps that count before they write (the plan's
    monthly limit, "assign to whoever has the fewest contacts") take a transaction-level advisory lock.
  - *Connections:* the runs share at most `DB_POOL_MAX` − 1 transactions, and none is open while an outside service
    answers.
  - *Time limits* (`WORKFLOW_TIMEOUTS`): 10 seconds for a webhook, from the address lookup to the end of the answer; 20 for a
    message, email or calendar; 30 for AI. A step that runs out of time is recorded as any other failed one. A run gets 15
    seconds in a row, then goes on in the next batch. No step starts after the tick's deadline (about 40 seconds in);
    claimed runs that weren't begun are given back.
- **The tick's schedule** (`packages/core/src/tick-schedule.ts`): what someone waits for (automations, messages, broadcasts,
  bookings, notifications, payments whose buyer closed the tab) runs every minute. The rest runs every 5 or 15 minutes, or hourly, each at its own minute, so
  no minute asks for everything: about 60 questions a minute, nearly all answered "nothing", was the other big part of the
  database's time. Each job's batch is bigger to match. `?all=1` runs every job (tests, or by hand, with the same secret).
  A new job goes in the schedule unless someone is waiting for it. When the first question finds the database busy, the run
  stops there with a 503 and the next minute tries again. pg_cron's own log (`cron.job_run_details`) keeps 3 days
  (`app.prune_cron_history`, hourly at :41, migration 1507).

### 4. Page builder: AI-first, no drag-and-drop (replaces Puck/GrapesJS)
Pages are built from a prompt, not by dragging blocks.

- **The AI fills in a page structure, it does not write raw HTML.** A page is JSON: a list of
  sections (`hero`, `benefits`, `testimonials`, `form`, `faq`, `pricing`, `cta`…) with their
  content, validated against a schema (zod). Our own React components draw each section.
  This keeps pages on-brand per agency, safe to serve on custom domains (no injected scripts
  on pages that collect leads), keeps forms connected to the CRM, works with any AI model,
  and lets small edits ("change the headline") touch one section instead of regenerating
  the page — fewer tokens for the client.
- **Click-to-edit** for text and images, so a typo doesn't need an AI round trip.
- **One set of page tools, offered two ways:**
  1. *In the app, with the client's own API key* (Anthropic/Claude, OpenAI, xAI/Grok). Keys are
     stored encrypted (AES-256-GCM, master key in server env), used only on the server, shown
     as the last 4 characters. Calls use each provider's official SDK (Anthropic SDK for Claude,
     OpenAI SDK for ChatGPT and for Grok's OpenAI-compatible API) with strict structured output
     against the page schema (`packages/core/src/page-schema.ts`). The model call runs outside
     any database transaction. **AI usage is billed to the client's account, not ours**; each
     request also counts toward the plan's monthly `ai_requests` meter.
  2. *Through our MCP server*, so anyone can build pages from Claude, ChatGPT or any MCP
     client using their own chat subscription. Tools such as `get_brand_kit`,
     `list_section_types`, `create_page`, `update_section`, `publish_page`; OAuth sign-in
     scoped to one sub-account, same permissions as the app. (Check Grok's MCP connector
     support when this is built.)
- The same MCP server can later expose CRM tools (search contacts, add notes, move deals).

### 5. Additions to the original stack
| Need | Choice | Cost at start |
| --- | --- | --- |
| Rate limits, caching, worker queues | Upstash Redis | Free tier |
| Error tracking | Sentry | Free tier |
| Contact search | Postgres full-text now; Typesense/Meilisearch only if it gets slow | $0 |
| Custom domains for published sites | Vercel to start; Cloudflare for SaaS if domain/bandwidth costs grow | — |
| Mobile app (Phase 5) | Expo / React Native | — |

#### Install as an app (PWA)
**Install app** in the user menu (`components/shell/install-app.tsx`) opens a chooser for the phone app: **iOS** opens its App
Store page, **Android** says "Coming soon" until `NEXT_PUBLIC_ANDROID_PLAY_STORE_URL` holds its Google Play address (set it on
Vercel and redeploy; `packages/core/src/app-stores.ts`). In the phone app itself the item reads "App installed". Nobody has to
install anything to use the CRM in a browser. The browser's own install still works from its menu: The manifest is `app/app.webmanifest/route.ts`, icons come from `lib/pwa.ts`, and `public/sw.js` is a small service worker that only
caches build files (`/_next/static/`) and shows `public/offline.html` when an app screen can't load. It never caches
pages or account data, so a signed-out or switched person never sees someone else's screens. Standalone layout: safe
areas for the notch / home bar (`data-safe-area` in globals.css) and no pull-to-refresh bounce. Free: no app stores.
The member portal installs separately, as the client's own app with its own manifest and service worker scoped to the
portal, and with the browser's own install prompt (docs/COURSES.md "Install the portal as an app"; `components/install-prompt.ts`).

#### Installed app branding
The installed app (name under the icon, icon, splash screen, favicon and theme colour) carries the brand of the screens
it was installed from (`packages/core/src/app-brand.ts`): an agency's team and its client accounts get the agency's
logo, name and brand colour (Agency settings → branding); an agency without a logo, and screens outside any agency
(`/`, `/workspaces`, sign-in), get the platform's own: ASR Media Pro's logo and `#2563eb` (`APP_BRAND_NAME`,
`APP_BRAND_LOGO_PATH` (`none` for the built-in icon) and `APP_BRAND_COLOR` override it). Sign-in on an agency's own app
domain uses that agency's. Clients' published pages, forms, booking and checkout pages carry none of it.
- The agency and client-account layouts' `generateMetadata` (`appMetadataFor` in `lib/pwa.ts`, from the cached
  `requireAgency` / `requireSubAccount`) link `/app.webmanifest?n=<name>&c=<colour>&p=<logo path>` (browsers fetch
  manifests without cookies, so the brand rides in the link; anything unreadable is the platform's), the favicon and
  the iPhone home-screen icon. One app per address (`id: "/"`): a new logo or colour updates an installed app.
- Icons are drawn from the logo by `GET /api/app-icon?p=<bucket>/<path>&k=favicon|192|512|maskable|apple&c=<colour>`
  (`packages/core/src/app-icon.ts`, sharp): the logo centred on a square tile, white behind a dark logo, the brand colour
  (dark grey when that's light too) behind a light one, a logo with its own solid background on that colour. 192 / 512
  and the favicon are rounded; `maskable` fills the square with the logo inside Android's 80% safe circle; `apple`
  (180) fills the square for iOS to round. Public, reads only the project's public Storage (`branding`, `media`),
  cached for a year (paths are unique per upload; bump `APP_ICON_VERSION` when the drawing changes); a logo that can't
  be read sends the built-in icon (`public/icon-*.png`) for 5 minutes.
- Each agency's people only ever see their own agency's branding: "/" and the `/workspaces` chooser use it too when
  everything the person works in belongs to one agency (`homeAppMetadata`, `lib/app-brand.ts`), and the agency and
  client-account screens remember it in this browser (`RememberAppBrand`, cookie `asr_app_brand`: the manifest
  link's query, nothing private; not for platform staff on a support visit), so the sign-in page an installed app
  opens after its session ends keeps the same icon and name. The default colour is `DEFAULT_BRAND_COLOR`, the same
  `--brand` the screens use, so the app's colours always match what the agency's screens show.
- Android builds the splash screen from the manifest: the brand colour behind the 512 icon and the name. iPhone shows
  the 180 icon on the home screen and a plain launch screen (no startup images). The student portal keeps its own
  manifest and plain graduation-cap icons.

## Expected monthly running cost at launch

Rough figures — check current pricing before signing up.

| Service | Plan | Approx. |
| --- | --- | --- |
| Supabase | Free while building; Pro once clients rely on it (backups, no pausing) | $0 → ~$25 |
| Vercel | Pro (Hobby is non-commercial only) | ~$20 per team member |
| Worker server (Phase 2+) | Small Railway/Fly.io/VPS instance | ~$5–10 |
| Trigger.dev, Sentry, Upstash | Free tiers | $0 |
| AI | Client's own keys or their own Claude/ChatGPT via MCP | $0 |
| Email (Phase 3) | Amazon SES, pay per use | ~$0.10 per 1,000 emails |

## Codebase layout

| Folder | What it is | Status |
| --- | --- | --- |
| `apps/web` | Dashboard for agencies, staff and clients (Next.js) | Phase 1 started |
| `apps/mobile` | The ASR CRM phone app for iPhone and Android: a Capacitor shell around the web app with native push (docs/MOBILE-APP.md) | Phase 1 |
| `apps/sites` | Published funnels/sites/booking pages, routed by custom domain | Phase 2 |
| `apps/wa-worker` | Always-on WhatsApp (QR) sessions (Go, whatsmeow), Docker; see `apps/wa-worker/README.md` | Built |
| `apps/worker` | The social planner's publisher, next to the WhatsApp worker; see `apps/worker/README.md` | Built |
| `services/drive-worker` | Copies files from Google Drive into clients' Libraries, on its own small server; see `docs/DRIVE-IMPORT.md` | Built |
| `services/meeting-bot` | Joins Google Meet calls and records them, on its own server; see `docs/NOTETAKER.md` | Built |
| `apps/web/src/app/api/mcp` | MCP server for AI page building (and later CRM tools), stateless Streamable HTTP (POST only: GET answers 405, since a stateless server has no event stream to keep open; every POST gets one JSON response that ends, `enableJsonResponse`. Tests: `apps/web/test/mcp-route-get.test.ts`, `mcp-route-post.test.ts`) | Done |
| `packages/db` | Schema, migrations, RLS policies, typed client | Phase 1 |
| `packages/core` | Business rules per module, no UI | Phase 1 |
| `packages/ui` | Shared design system (extract from `apps/web` when `apps/sites` starts) | Later |

## iPad and narrow pages

From 1024 px the 256 px menu is open, so an iPad held upright has the `lg:` rules but only about 700 px for the page. Size
wide cards and tables by their own width (`@container`), not the screen's: the dashboard's onboarding card, and the
Contacts, Deals, Members and Appointments tables, which leave out their least needed columns when narrow (phones show the
same as before; Contacts columns someone picked themselves always stay). A table that still has to scroll sideways gets
`scroll-cue` (globals.css), a shadow at the edge with more behind it. `apps/e2e/tests/332-ipad-portrait.spec.ts` opens the
client tabs at 1024 × 1366 and 768 × 1024 and fails on squeezed, overlapping or cut-off content.
