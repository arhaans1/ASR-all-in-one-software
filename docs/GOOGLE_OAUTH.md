# Google sign-in app (Calendar, Meet and sign-in only)

One Google OAuth app, owned by ASR Media Pro, is used for:

- **Your calendar** (My profile → Calendar) and booking-calendar sync: free/busy, and adding /
  moving / removing the events we create, with **Google Meet links** for calendars set to
  "Google Meet". Scopes: `openid`, `email`, `calendar.events`, `calendar.freebusy`.
- **Sign in with Google** (dashboard and student portal): `openid`, `email`, `profile`.

"Import from Google Drive" uses a **separate** OAuth client (`GOOGLE_DRIVE_OAUTH_CLIENT_ID`; docs/DRIVE-IMPORT.md "Google
setup"). Don't add its restricted scope, `drive.readonly`, to this app.

**The app is verified and in production (20 Dec 2026), so "Connect Google Calendar" and "Reconnect
Google Calendar" on My profile → Calendar use it** (`/api/calendar-oauth/google/start?for=me`; the
older `/api/google-calendar/connect` sends there too) whenever `GOOGLE_OAUTH_CLIENT_ID` and
`GOOGLE_OAUTH_CLIENT_SECRET` are set (`googleConnectViaComposio` is false).

Before verification, Google Calendar was connected through **Composio** (its managed Google app). Those
connections keep working, with busy times, booking events, Meet links, their status and Disconnect,
until the person reconnects or disconnects (`googleViaComposio`, on while `COMPOSIO_API_KEY` is set). A
direct connection always wins over a Composio one, and a direct Google reconnect removes the person's
Composio Google connection (at Composio too). The switch `GOOGLE_CALENDAR_VIA_COMPOSIO`:

- unset (the default): new connections direct, existing Composio ones still used;
- `true` (`on`, `1`, `yes`): new connections through Composio again. If Composio then refuses because
  of a setup problem on our side (a rejected key, a missing auth config), the button falls back to this
  app (`googleDirectFallback`);
- `off` (`false`, `0`, `no`): Composio Google connections aren't used at all. Their rows stay, so
  turning it back on needs no reconnect.

Zoom goes through Composio either way (zoom.ts); this switch doesn't touch it.

**Scopes in the current verification request: `openid`, `email`, `profile`, `calendar.events`,
`calendar.freebusy`.** Nothing else.

**No YouTube permission.** The app does not ask Google for any YouTube access (the
`youtube.force-ssl` scope and "Connect YouTube" were removed on 13 Dec 2026, so verification covers
Calendar and sign-in only). Live webinars take a **YouTube live link** instead: the host goes live in
YouTube Studio (Create → Go live → Webcam),
copies the stream's share link and pastes it in the webinar's Setup (or with the MCP tool
`set_webinar_live_link`); the watch page plays it in the wrapped player. Watch, `/live/` and
`youtu.be` links are accepted; a channel page is refused.

**To finish in Google Cloud console (Arhaan):**
- **Data access**: remove `youtube.force-ssl` so the verification request lists only `openid`,
  `email`, `profile`, `calendar.events`, `calendar.freebusy`.
- **Clients → the web client**: the `/api/youtube-oauth/callback` redirect URI can be deleted (the
  route no longer exists).
- **Library**: YouTube Data API v3 can be disabled.
- **Vercel**: `YOUTUBE_OAUTH_ENABLED` does nothing any more and can be deleted.

One client account (ASR Media Pro's own) still has a YouTube sign-in saved from before. Its webinar
Setup tab shows "Old YouTube connection" with a button that deletes it and revokes it at Google
(also the MCP tool `disconnect_youtube`).

Cost: free. Google charges nothing for the Calendar API at our volume, and Meet links come with the
host's own Google account.

## 1. Create the app (Google Cloud console, free)

1. <https://console.cloud.google.com> → create a project, e.g. "ASR All-in-One".
2. **APIs & Services → Library**: enable **Google Calendar API** (nothing else).
3. **Google Auth Platform → Branding** (OAuth consent screen):
   - App name: ASR All-in-One. Support email: an ASR address.
   - App logo: 120×120 px PNG (needed for verification).
   - App home page: `https://asrmediapro.com` (or a public page about the CRM).
   - Privacy policy: `https://asrmediapro.com/privacy`. Terms: `https://asrmediapro.com/terms`.
   - Authorized domain: `asrmediapro.com`.
4. **Audience**: User type **External**, publishing status **In production** (while it's still
   "Testing", only listed test users can connect, and their tokens expire after 7 days).
5. **Data access**: add only the scopes above (`openid`, `email`, `profile`, `calendar.events`,
   `calendar.freebusy`). No YouTube scope.
6. **Clients → Create client → Web application**, with these authorized redirect URIs:
   - `https://crm.asrmediapro.com/api/calendar-oauth/google/callback`
   - `https://crm.asrmediapro.com/api/learn-oauth/google/callback` (students: "Continue with Google" on course portals)
   - (optional, for testing) `https://asr-all-in-one.vercel.app/api/calendar-oauth/google/callback`
7. Put the client ID and secret in Vercel as `GOOGLE_OAUTH_CLIENT_ID` and
   `GOOGLE_OAUTH_CLIENT_SECRET`, and redeploy.

Until the app is verified, people see "Google hasn't verified this app" (they can continue via
Advanced), and at most 100 people can connect.

## 2. Verification (removes the warning and the 100-person cap)

`calendar.events` and `calendar.freebusy` are **sensitive** scopes, not restricted ones
(`openid`, `email` and `profile` are non-sensitive), so no paid security assessment (CASA) is needed. Google reviews the app itself,
usually in a few days to a few weeks. It needs:

| What | Detail |
|---|---|
| Verified domain | `asrmediapro.com` verified in Google Search Console by an owner of the Cloud project |
| Home page | Public, on the verified domain, describing the app and linking to the privacy policy |
| Privacy policy | Public, on the verified domain. It must say what Google data is used (calendar free/busy, events the app creates) and why, that it's not sold or used for ads, and follow the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy) including the **Limited Use** wording |
| Terms of service | Public link (recommended) |
| Logo, app name, support email | As on the consent screen; the name must match the home page |
| Scope justification | One or two sentences per scope, e.g. "calendar.events: create, move and delete the booking events (with Meet links) in the host's own calendar"; "calendar.freebusy: hide times the host is busy" |
| Demo video | Unlisted YouTube video: the consent screen (with the app name and URL visible), then each scope in use (connect Google under My profile → Calendar, book a slot, the event with its Meet link appearing in Google Calendar, a busy time hiding a slot) |
| Contact | Developer contact emails that Google can reach |

Submit from **Google Auth Platform → Verification center**.

## Notes

- Meet links are made with the Calendar API (`conferenceData.createRequest`, type
  `hangoutsMeet`) in the host's own calendar. No separate Meet API or paid Workspace plan is
  needed; a free Gmail account works.
- Zoom links are on hold until the owner picks a provider.

## Sign in with Google

- **Dashboard** (`/login`): Supabase's Google provider (Supabase → Auth → Providers → Google, same
  client; redirect URI `https://<project>.supabase.co/auth/v1/callback` on the Google client; the
  app's `/auth/confirm` exchanges the code). Invitations keep working through `?next=`.
- **Student portal** (`/learn/<account>`): the app's own OpenID sign-in (scope `openid email`),
  callback `/api/learn-oauth/google/callback` on the main app address. The verified Google email
  must belong to an active course student or community member of that account; the visitor then
  gets the usual student session on the portal's own address (also on custom domains).
- Public pages for verification: `/privacy` and `/terms`, linked from both sign-in pages.
