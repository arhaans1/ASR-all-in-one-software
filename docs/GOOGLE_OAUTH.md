# Google sign-in app (Calendar, Meet, YouTube)

One Google OAuth app, owned by ASR Media Pro, is used for:

- **Your calendar** (Account → Your calendar) and booking-calendar sync: free/busy, and adding /
  moving / removing the events we create, with **Google Meet links** for calendars set to
  "Google Meet". Scopes: `openid`, `email`, `calendar.events`, `calendar.freebusy`.
- **YouTube Live** for webinars: scope `youtube.force-ssl`.

Cost: free. Google charges nothing for the Calendar or YouTube Data APIs at our volume, and Meet
links come with the host's own Google account.

## 1. Create the app (Google Cloud console, free)

1. <https://console.cloud.google.com> → create a project, e.g. "ASR All-in-One".
2. **APIs & Services → Library**: enable **Google Calendar API** and **YouTube Data API v3**.
3. **Google Auth Platform → Branding** (OAuth consent screen):
   - App name: ASR All-in-One. Support email: an ASR address.
   - App logo: 120×120 px PNG (needed for verification).
   - App home page: `https://asrmediapro.com` (or a public page about the CRM).
   - Privacy policy: `https://asrmediapro.com/privacy`. Terms: `https://asrmediapro.com/terms`.
   - Authorized domain: `asrmediapro.com`.
4. **Audience**: User type **External**, publishing status **In production** (while it's still
   "Testing", only listed test users can connect, and their tokens expire after 7 days).
5. **Data access**: add the scopes above.
6. **Clients → Create client → Web application**, with these authorized redirect URIs:
   - `https://crm.asrmediapro.com/api/calendar-oauth/google/callback`
   - `https://crm.asrmediapro.com/api/youtube-oauth/callback`
   - `https://crm.asrmediapro.com/api/learn-oauth/google/callback` (students: "Continue with Google" on course portals)
   - (optional, for testing) `https://asr-all-in-one.vercel.app/api/calendar-oauth/google/callback`
7. Put the client ID and secret in Vercel as `GOOGLE_OAUTH_CLIENT_ID` and
   `GOOGLE_OAUTH_CLIENT_SECRET` (YouTube uses the same pair), and redeploy.

Until the app is verified, people see "Google hasn't verified this app" (they can continue via
Advanced), and at most 100 people can connect.

## 2. Verification (removes the warning and the 100-person cap)

`calendar.events`, `calendar.freebusy` and `youtube.force-ssl` are **sensitive** scopes, not
restricted ones, so no paid security assessment (CASA) is needed. Google reviews the app itself,
usually in a few days to a few weeks. It needs:

| What | Detail |
|---|---|
| Verified domain | `asrmediapro.com` verified in Google Search Console by an owner of the Cloud project |
| Home page | Public, on the verified domain, describing the app and linking to the privacy policy |
| Privacy policy | Public, on the verified domain. It must say what Google data is used (calendar free/busy, events the app creates, YouTube live streams) and why, that it's not sold or used for ads, and follow the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy) including the **Limited Use** wording |
| Terms of service | Public link (recommended) |
| Logo, app name, support email | As on the consent screen; the name must match the home page |
| Scope justification | One or two sentences per scope, e.g. "calendar.events: create, move and delete the booking events (with Meet links) in the host's own calendar"; "calendar.freebusy: hide times the host is busy"; "youtube.force-ssl: create and manage the client's own YouTube live broadcasts for webinars" |
| Demo video | Unlisted YouTube video: the consent screen (with the app name and URL visible), then each scope in use (connect "Your calendar", book a slot, the event with its Meet link appearing in Google Calendar, a busy time hiding a slot; scheduling a YouTube live webinar) |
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
