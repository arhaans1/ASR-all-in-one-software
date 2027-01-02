# Courses

Courses live in each client account (**Courses** in the sidebar, module key `courses`). Students open them in the
student portal at `/learn/<account>` after signing in with an emailed link. Videos are video files from the Library (the
lesson's **Add from Library**) or links (unlisted YouTube, Vimeo, Bunny, Loom, Google Drive or an .mp4); the new-course
dialog says both.

- **Content**: modules hold lessons. A module can unlock some days after the student enrols ("drip").
- **Access**: an enrolment comes from a payment for a product linked to the course, an automation's "Give course
  access" step, or the team adding a student by email. Revoking it closes the course.
- **Progress**: students mark lessons complete; the team sees each student's progress on the course's Students tab.

## Signing in

The portal's sign-in box, top to bottom, the same on the sign-in page and the About page, at `/learn/…` and on portal
domains:

1. **Continue with Google** (`packages/core/src/student-google.ts`).
2. **Email me a code**: the member types their email, gets a 6-digit code and types it right there; the sixth digit sends
   it. Resend after a minute, or **Different email**.
3. **Send a sign-in link**, small underneath: swaps the form for the sign-in link by email (24 hours), as before, and
   **Use a 6-digit code instead** goes back. The email typed is kept.

Codes follow the security model of `/login`'s (docs/ARCHITECTURE.md "Sign-in codes") with the same code and hash helpers
(`login-otp.ts`), but apart from it: members aren't app users, so they have their own table, `portal_login_otps` (migration
1503), and a portal's code can never open the app.

- Only an HMAC of the code is stored (a salt per code, a server-side secret). It lasts 10 minutes, works once, is
  replaced by the next one and locks after 5 wrong tries. Limits: one a minute and 5 per 15 minutes per email and portal,
  20 per 15 minutes per IP.
- `app.portal_login_otp_issue`, `_pending` and `_verify` are `app_service` only and need the portal named in the transaction
  (`setPortalScope`). A code is for one portal (docs/MULTI-PORTAL.md) and its members (`app.student_lookup`, as for the link
  and Google); access is checked again when the code is typed.
- A member's other emails sign in too (docs/CONTACTS.md "Other emails"). One typed on a public page with a member's number waits
  for the team; asking to sign in with it sends that address an email saying which one works (`app.portal_held_email`).
- The page never says whether an email is a member's: a row is written either way, limits, words and wrong-try counts
  are the same, and the email goes out after the reply. As with the link, a contact without access to this portal gets the
  "no access yet" email, and a stranger nothing.
- The email comes from the account's own email with the portal's name, logo and colour (never the platform's), the code in
  large digits and in the subject. The copy kept in Conversations hides the code, as it hides sign-in links.
- A right code opens the same 30-day session as a link (`openStudentSession` in `apps/web/src/lib/learn.ts`), starts the "Signed
  in to the student portal" automations, and lands on the share link they came with (`safePortalNext`) or the portal's home.
- Code: `packages/core/src/portal-login.ts`, `sendStudentCode` in `courses.ts`, `sendPortalCodeAction` / `verifyPortalCodeAction` in
  `apps/web/src/app/learn/[subAccountId]/actions.ts`, `_ui/code-sign-in.tsx`. e2e: `312-portal-sign-in-codes.spec.ts`.

### WhatsApp codes

An agency's own number sends its client accounts' portals' codes when it's connected and its template is approved, even with
the platform's off (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes"). Otherwise the platform's does:

With `OTP_WHATSAPP_CHANNEL_ID` set (`whatsAppSignInEnabled()`, the same switch as `/login`), every portal of every account
shows an **Email / WhatsApp** choice above the code form, on the sign-in page, the About page and portal domains. WhatsApp takes
a phone number (India `+91` unless another country is picked) and has no sign-in link. While it's unset nothing shows and the
server refuses both steps.

- Codes go out from the platform's own number with its `asr_login_otp` template (`sendWhatsAppOtp`), for all accounts, so the
  sender is ASR's number, not the business's. They're paid for on that WhatsApp account. Nothing is kept in Conversations.
- Same codes, limits, wording and session as by email: rows in `portal_login_otps` with `channel` `whatsapp` and the E.164 number in
  `email` (migration 1528), so the limit per IP counts both kinds together. `app.portal_login_phone_issue` / `_verify` are
  `app_service` only. A number that isn't a member's gets the same answer and no message at all.
- **Which member** (`app.portal_phone_members`): contacts of this account only, with access to this portal
  (`app.student_has_access`), whose saved phone is the same number with its country code (`app.phone_digits`): spaces, dashes,
  `+91`, `91`, `0091`, a leading 0 or just the 10 digits all match. A number saved without a country code is Indian, as
  everywhere in the app; the last 10 digits alone never match, so `+1 98765 43210` isn't `+91 98765 43210`. A number is one
  contact's (docs/CONTACTS.md "One number, one contact"); where two from before still share one, the contact who signed in last
  is used, else who bought, else who has more courses, else the oldest. Checked again when the code is typed.
- **Numbers from public forms are held.** Forms, bookings and checkouts find a contact by email and save the phone typed with
  it, so anyone who knows a member's email could put their own number on them. When a phone changes on a contact who already
  has portal access, a paid order or a document, and no signed-in team member changed it, the new number is kept in
  `portal_phone_holds` (trigger `hold_portal_phone` on `contacts`) and can't sign in: that member uses their email or Google. The
  contact shows the new number as before. The team allows a number by entering it: if the contact already shows it, clear the
  phone, save, then enter it again. A lead's phone (nothing behind the sign-in yet) isn't held.
- Code: `portalLoginPhone` in `portal-login.ts`, `sendPortalWhatsAppCodeAction` in the portal's `actions.ts`. e2e:
  `342-portal-whatsapp-codes.spec.ts`.

## Inviting students

Adding a student on the course's Students tab (or a member on a community's Members tab, or with the MCP tools
`enroll_student` / `add_community_member`) emails them by default ("Send them a sign-in link"): "You now have access
to <course>" from the account's own email (Settings → Email: built-in, mailbox or SMTP), with a link that signs them
in to the portal and works for **7 days**, and the portal address to sign in again later. Each active student and member
has **Send sign-in link** in the list (MCP `send_portal_link`), which sends the same 24-hour link as the portal's own
sign-in form.

- The link (and the "Student portal" address on the Students and Members tabs, and the MCP tools' `portalUrl`) is on
  the account's own domain once one is live (Funnels → Domains; `/learn/<account>` works on any of its domains), else on
  the app's address. Domains are read as the team member, who needs Funnels access to see them (`portalOrigin`); both
  addresses work. The portal's browser tab shows the business's name ("Community · <business>", signed out
  "Sign in · <business>"), never the platform's (see "Portal branding").
- Nothing is sent while the course, the community, or a course's group's course is a **draft**: students can't sign in
  to a draft (`app.student_has_access`), so the team sees why ("… is a draft. Publish it, then send them a sign-in
  link") instead of a link that wouldn't work. The Add form shows the same warning.
- The team side reads the course or community as the person (RLS, `portalTarget`), then sends the link the same way the
  sign-in form does (`sendStudentLink` with `withService`: `app.student_lookup`, `app.queue_system_email`), so the
  email shows in the contact's conversation. The result (sent, no access, invalid email, failed) is shown to the team;
  the public sign-in form still shows one message whatever happened.
- Code: `sendStudentLink` / `portalTarget` / `portalLinkMessage` in `packages/core/src/courses.ts`,
  `apps/web/src/lib/portal-link.ts` (`emailPortalLink`).

## Portal branding

The portal is the client's, so it shows the client account's own brand, signed in or not. **Courses & Community →
Branding** (account admins; 0945/0946) sets the portal's own look; every field is optional and falls back to the brand
kit, then the agency, so with nothing set the portal looks as it always did:

| Field | Where members see it | Falls back to |
| --- | --- | --- |
| Portal name, tagline | Header, sign-in page ("Sign in to <name>", tagline under it), browser tab, installed app, link previews | Brand kit **Business name** (else the account's name, 0922), brand kit tagline |
| Logo, logo for dark mode | Header and sign-in page; the dark one in the dark theme | Settings → Logo (and its dark-mode logo), else the agency's |
| App icon (512×512) | Browser tab icon, installed app icon (manifest) | The logo, else the portal's own icon |
| Cover (1600×500) | Top of the sign-in box and above the courses (Learning) | none |
| Welcome banner (any shape, shown whole; 1680×600 suits it best) and welcome message | Top of the Community tab (`{first_name}` becomes the member's name); the banner takes the place of the main community's own banner | none |
| Sign-in background (1920×1080) | Behind the sign-in box | none |
| Link preview image (1200×630) | `og:image` / Twitter card when the portal link is shared | none |
| Brand colour, accent colour | Buttons, tabs, badges; the accent colours progress bars | Brand kit colours 1 and 2, else the agency's colour |
| Theme | Light, dark, or the member's device ("system"); each member can change it for themselves in the account menu ("Portal on phones") | Light |
| Font | One of ten Google Fonts (Inter, Poppins, Montserrat, Lato, Open Sans, Roboto, Nunito, DM Sans, Playfair Display, Merriweather) | The app's own |
| What you call members / your team | Across the portal (`portalWords` in `packages/core/src/portal-words.ts`): the Members tab, page and search, member counts (About page, community, groups), chats, My account, joining and approval notes, assignment feedback, and the badge on the team's posts and lesson replies. Entered as plurals ("Students", "Coaches"); the singular ("Student", "Coach" on the badge) comes from the ending, and words are lower-cased inside sentences ("the coaches look at each request") unless written like "VIPs" | "Members", "Team" |
| Portal name, logos, brand colour (again) | Emails from the portal: sign-in links, reply and chat notices, event reminders | The account's usual email look (Settings → Logo, business name) |

The tab has one **Save branding** button, recommended sizes under each image (upload, or pick from the Library), and a
live preview of the portal header, sign-in box and a course card in light and dark. At the bottom of every portal page
are the business's own **Privacy** and **Terms** links (Settings → Brand kit; nothing is shown until they're added).
The platform's own pages are never linked.

- `portal_settings` (one row per account; RLS: read with Courses or Community, written by account admins
  (`app.can_manage_sub_account`); https images only, `#rrggbb` colours, the listed themes and fonts). Core:
  `getPortalSettings` / `savePortalSettings` (`packages/core/src/portal-settings.ts`; the browser-safe lists are in
  `portal-look.ts`).
- `app.portal_look(sub, fallback_only)` (SECURITY DEFINER, app_service only) returns the look after the fallbacks for an
  account that isn't deleted; `fallback_only` ignores what's saved, for the tab's preview. The portal reads it once per
  request (`brandFor` in `apps/web/src/app/learn/[subAccountId]/_ui/load.ts`, falling back to the older `app.portal_brand`
  until 0946 is in a database) and lays it over `student_home`'s agency branding. An unknown account's portal is a 404.
- The dark theme: the portal is drawn in black and white (`bg-white`, `text-black/60`…), so `data-portal-theme="dark"`
  (or `system` on a dark device) swaps Tailwind's `--color-white` and `--color-black`; anything on the business's
  colour (an inline background) keeps white text (`globals.css`).
- Portal emails: `sendStudentLink`, `sendReplyNotice`, the member chat notice and community event reminders queue their
  message with `portal: true`. `deliverEmail` then reads `app.portal_look` (these sends run `withService`) and uses the
  portal's name, https logos and `#rrggbb` brand colour in the shared email layout (header, button colour, "You're
  receiving this because of your activity with <portal name>"). If the look can't be read, the email goes out with the
  account's usual look. Designed emails and every other email are unchanged.
- MCP: `get_portal_branding`, `set_portal_branding` (only the fields passed change; `""` or null clears one). The brand
  kit's own fields: `get_brand_kit` returns `businessName`, `privacyUrl` / `termsUrl`; `update_brand_kit` takes
  `business_name`, `privacy_url` / `terms_url`.

## Portal domain

The portal can run on the client's own domain, like `learn.yourbusiness.com`, instead of `<app>/learn/<account>`.
**Courses & Community → Domain** (account admins; 0954/0955) shows the portal's link to share (with a QR code), adds the
domain, shows the DNS record to add with copy buttons, **Check now**, the status and **Remove**, with the usual
stumbling blocks: use a subdomain, Cloudflare's proxy must be **DNS only** (grey cloud), CAA records must allow
letsencrypt.org, and DNS can take up to 24 hours. Statuses and www. work as in docs/FUNNELS.md "Connecting a domain". The `/learn/<account>` link keeps working everywhere.

- `domains.purpose` (`site`, the default: pages and websites as before; `portal`: the member portal), at most one portal
  domain per account (`domains_one_portal_idx`). A portal domain has no home page. It is registered with the host for
  automatic HTTPS like any domain (Pages & websites → Domains lists both). RLS: `domains_select` (Pages & websites) as
  before, plus `domains_select_portal` so account admins without Pages & websites see the portal's domain; writing is
  `domains_write` (account admins) as before.
- `app.resolve_domain` also returns `purpose` (dropped and created again in 0955 with the same body, security and grants).
- Routing: the proxy sends a portal domain's visits to the portal: `/` and `/login` to `/learn/<account>` (the sign-in page
  when signed out), `/<path>` to `/learn/<account>/<path>`, and sets `x-asr-portal: <account>` on the request (removed
  from every other request, so a visitor can't send it). `/learn/<account>/…` on the portal domain (sign-in links, Google
  sign-in coming back) is told the same. The pages build their links from `portalBase(sub)` (`apps/web/src/lib/portal-base.ts`:
  `""` there, else `/learn/<account>`), so members see clean paths. `/api/…` and `/_next/…` stay with the app.
- Old addresses: a path that isn't one of the portal's own follows the domain's saved redirect first (Pages & websites →
  Domains → **Redirects**; docs/FUNNELS.md "Sitemap, robots.txt and redirects"), e.g. links in emails from before a move here.
- The session cookie: signing in on the portal domain sets `asr_learn` for the whole domain (path `/`) and lands on `/`;
  sign-out removes it there. A visit carrying `asr_learn` goes through the proxy (`NEEDS_PROXY` in next.config.ts and the
  proxy's matcher, kept equal by `test/edge-routes.test.ts`); without it, the CDN's rewrite for clients' domains sends
  `/` and `/<slug>` to the edge-cached `/cdn/site` copy, which answers a portal domain with a 307 to `/login`.
- Links the team shares and the emails use the portal's address (below, "Portal address"): the portal domain first once it's
  active; their `/access/…` sign-in link works there.
- MCP: `add_domain` with `purpose: "portal"` (admins with Courses or Community; no `home_page_id` / `funnel_id`),
  `list_domains` returns each domain's `purpose`, `verify_domain` and `remove_domain` work for it too.

## Install the portal as an app

Members install the portal as the business's own app, like the team app's **Install app**, never the team app or the
platform's. Signed in, the account menu (the avatar at the top right, "Portal on phones") has **Install app** and
**My account** has an **App** card with the same button. Chrome, Edge and Android show the browser's own
install prompt; iPhone and iPad (Safari has none) show the Share → **Add to Home Screen** steps; other browsers the
browser-menu steps. All the wording uses the business's name. Running as the installed app (or just installed), the
menu item goes away and the card says **App installed**.

- What installs is the portal's own manifest (`/learn/<account>/app.webmanifest`, linked by the portal's layout): the
  business's name, app icon and colour (Branding), `start_url`, `scope` and `id` the portal's home: `/learn/<account>`
  (or `/learn/<address name>`) on the app's address, `/` on the portal domain. The installed app opens on the community
  and courses, and links outside the portal leave it.
- Its service worker is the portal's own, `<portal>/portal-sw.js` (`app/learn/[subAccountId]/portal-sw.js/route.ts`; on
  the portal domain the proxy brings `/portal-sw.js` there), registered with the portal's home as its scope.
  `Service-Worker-Allowed` names that scope, so it covers `/learn/<account>` itself and nothing else on the host: never
  the team app (which keeps `/sw.js`, scope `/`), and the team app's worker doesn't control the portal (the longer
  scope wins). It stores nothing: pages come from the network, with a plain "You're offline" notice when there's no
  connection. No push here.
- The browser's install state (`beforeinstallprompt`, standalone, iPhone) is shared with the team app's menu item
  (`components/install-prompt.ts`); the portal's steps are `app/learn/[subAccountId]/_ui/install-app.tsx`
  (`useInstall` and `InstallSteps`, used by the account menu and the App card).
- e2e: `246-portal-install-app.spec.ts`.

## Portal address

Without its own domain, the portal's link ends with a name instead of the account's id: `<app>/learn/<slug>`, like
`/learn/smile-dental`. **Courses & Community → Domain → Portal address** (account admins; 0956/0957) sets it, suggested
from the account's name; empty goes back to the id. Old `/learn/<account>` links keep working.

- `portal_settings.slug`: 3–32 lowercase letters, numbers and hyphens (`portal_settings_slug_check`, so never an id),
  unique across all accounts (`portal_settings_slug_key`; "That address is taken"). Written by account admins with
  Courses or Community (`portal_settings_write`), with `setPortalSlug` (`packages/core/src/portal-address.ts`).
- One address for every link (`app.portal_address_of`, for the server's own sends, `app_service`; `app.portal_address`, the
  same for a team member with Courses or Community): the account's live portal domain (the portal at its root), else a
  live site domain with `/learn/<slug>`, else the agency's own live app domain (`branding.appDomain` with
  `appDomainStatus` active) with `/learn/<slug>`, else the app's address with `/learn/<slug>` (`<slug>` is the id while
  there's none). In core: `portalUrl(tx, sub, appOrigin)` (as the team member) and `memberPortalUrl` (withService). Used by
  sign-in links and invitations, reply and chat notices, event reminders, the Overview, Domain, community and course
  pages' links, "Send sign-in link", and the MCP's `portalUrl`s.
- Routing: `/learn/<slug>/…` is rewritten by the proxy to `/learn/<account>/…` with `x-asr-portal-slug: <account> <slug>`
  on the request (removed from every other request), so `portalBase` gives `/learn/<slug>` and the pages' links keep the
  name. A page visit (GET with `Accept: text/html`, not a React navigation, server action or prefetch) to an old
  `/learn/<account>/…` of an account with a name gets a 307 to `/learn/<slug>/…`; the visitor's `asr_learn` session and a
  preview's cookies are set again for the new path, so nobody is signed out. Calendar feeds and the portal domain are
  left as they are. Which account a name belongs to comes from `app.portal_route(key)` (anon: the same as visiting the
  address) through the edge-cached `/api/portal-route/<key>`, purged (`portal-route:<key>`) for the old name, the new one
  and the id when the name changes.
- Cookies: signing in at `/learn/<slug>` sets `asr_learn` for that path; "Open member portal" and "Preview as member" set
  theirs for both `/learn/<account>` and `/learn/<slug>`; sign-out and "Exit preview" remove both.
- MCP: `set_portal_address` (account admins), and `get_portal_branding` returns `portalAddress` and `portalUrl`.

## Share links

**Courses & Community → Overview → Share links** lists a link, with **Copy link** and a **QR code** (PNG and SVG, made in
the browser), for each published course (`/c/<course>`), each live group (`/groups/<group>`, with who can join) and each
upcoming event in a live community (`/calendar?e=<event>`, which highlights it; a member who can't see it is told so).
They start from the portal's own address (`portalUrl`, "Portal address"), and the portal's home link (also on the Domain
tab) has its own copy and QR code. `portalShareLinks(tx, sub)` (`packages/core/src/portal-address.ts`) reads them as the
team member (RLS: Courses and Community each show their own).

Someone who opens one signed out goes to the sign-in page with `?next=<path>`, and lands on that page once signed in:
the email link carries it (`sendStudentLink`'s `next`, `/access/<token>?next=`), and so does "Continue with Google"
(in the signed state, `t`). `safePortalNext` only lets through a path inside the portal (no other site, `//`, or the
sign-in steps themselves). Portal pages pass their own path to `requirePortal(sub, next)`; a member already signed in
who opens the sign-in page with `?next=` goes straight there. MCP: `list_portal_links`.

## Team in the portal

Everyone on the team with **Courses** or **Community** in a client account (`courses.view` or `community.view`) has their
own identity in that account's member portal: a contact linked to them (`contacts.team_user_id`, 0925/0926), tagged
**Team**, with every course (drafts too) and the main community and every group. **Open member portal** at the top of
Courses & Community opens the portal in the same tab, signed in as them. When the pointer rests on it (or a finger
touches it, or it gets keyboard focus) it signs them in ahead (a POST to `/s/<account>/open-portal`, from the app's own
pages only) and fetches the portal's first page (speculation rules, in Chrome), so the click usually shows the portal at
once; the link itself (a plain GET, also for a new tab on purpose) does the same sign-in. Both are one transaction as
the person (`openTeamPortalHome`: `app.team_portal_contact` and the portal's address name). It isn't a preview: what they post, like or
complete is saved, as them.

- **Draft courses** open in their portal with a **Draft** badge (on the course card and in the course outline), so they
  can check a course before launch. Students never see a draft, even one they're enrolled in. One rule for every portal
  read and write (`app.course_visible(status, source)`, 0944: published, or a draft for a `team` enrollment) in
  `student_home`, `student_space`, `student_course`, `student_lesson`, `student_save_video_position`,
  `student_submit_quiz`, `student_submit_assignment` and `student_comment_enrollment`; the first three also return the
  course's `status`.
- Linked automatically: a client-account member when their membership, role or permissions change (and, once, for
  everyone already on the team when 0926 was applied); an agency-wide person the first time they press **Open member
  portal** (`app.team_portal_contact`). The contact with their email is used if there is one (it keeps its tags and
  history), else a new one is made (source `team`). One person, one portal contact per account (unique index).
- **Sign out** of the portal sticks: it sets `asr_learn_out` (30 days, the portal's cookie paths; its value is the app
  user who signed out), and while that person is the one signed in to the app, the sign-in page shows **Continue**
  instead of signing them straight back in, also when a lesson or other portal link is opened later. Signing in again
  (**Continue**, **Open member portal** or a sign-in link) removes it.
- Their access has source `team` (enrollments and community memberships). It's given again for every new course and
  group (triggers on `courses` and `communities`). Losing Courses and Community there (or leaving the account) unlinks
  the contact, takes off the **Team** tag and ends only the `team` access: a course they bought, were given by an
  automation or added to by hand stays. Buying or being given a course they had as the team makes it theirs (`grant_course`
  and the team's Add student / Add member turn `team` into that source).
- Not members: team access never starts automations (`contact_created` for a new team contact, the **Team** tag, course
  and community access, course opened, lessons and modules completed, quizzes, portal sign-in), isn't counted on the
  Students and Members tabs, course and community counts or Progress, and stays off the leaderboard and announcement
  emails unless they also have access of their own (`app.portal_members`, `app.has_member_access`). The portal's
  Members tab does list them, with an **Admin** pill (or your word for the team), and its total matches the About card (docs/COMMUNITY.md
  "Members tab").
- A contact made only for the team (source `team`, still linked) doesn't count against the plan's contact limit
  (`app.agency_usage`) and isn't sent broadcasts (`app.start_broadcast`). It shows in Contacts with the **Team** tag. A
  contact that was already there and was linked by email keeps counting and receiving as before.
- Only `app.team_portal_sync` links a contact to a person (a trigger refuses anything else, `contacts_team_guard`); the
  internal helpers (`app.user_can`, `app.team_portal_sync`) aren't callable from the app. The portal session is the
  same signed student session as an emailed link (`/s/<account>/open-portal` sets it after `app.team_portal_contact`
  passed for the signed-in person) and ends any preview in that browser.
- The same login: opening the portal's address while signed in to the app (with Courses or Community there) signs them
  straight in as their Team contact (`teamPortalLogin` in `apps/web/src/lib/team-portal.ts` reads the app session, never
  redirecting, and sends them through `/s/<account>/open-portal`). After **Sign out** in the portal
  (`?signedout=1`) the sign-in page shows **Continue as <email>** instead. No second password or sign-up. On a client's
  own domain the app's session isn't sent, so there it's the button at the top of Courses & Community, or the email link.
- **Their own name and email (1160).** The portal shows a team member's app login, not their CRM contact, which forms and
  the team can change: `app.student_home`'s `student` (first name, full `name`, email) and `app.member_display_name`
  (posts, comments, Members) read `profiles.full_name` and `profiles.email` first, the contact's fields only as a
  fallback. A member's (no app login) come from their contact, as before.
- **One person per browser (1160).** A team member's portal session belongs to their app login: whenever someone is
  signed in to the app on that browser, `currentStudent` (`apps/web/src/lib/learn.ts`, every portal page and action)
  asks `app.student_team_user` (app_service, after the signed session) whose login the session's contact is, and ends
  the session when it's someone else's. The home page then opens the portal as the person now signed in (through
  `/s/<account>/open-portal`). Members' sessions, previews and portal domains (no app cookie) are unaffected.
- Never the other way: signing in to the portal (email link or Google) or being given a course or group never creates
  an app user, a membership or a team link. Only a staff membership with Courses or Community links a contact.
- Code: `openTeamPortal` (`packages/core/src/team-portal.ts`), `apps/web/src/app/s/[subAccountId]/open-portal/route.ts`,
  `OpenPortalButton`; tests in `packages/db/test/team-portal.test.ts`.

## Courses & Community area

Courses and Community are one sidebar item, **Courses & Community** (`/s/<sub>/learning`), shown to anyone with the
Courses or Community module; both permission keys stay as they are and each tab follows its own
(`learning/access.ts` `requireLearning`):

- **Overview** (`learning/page.tsx`, core `learningOverview`): the portal link (`portalOrigin`, with a QR code), members
  (everyone on the portal's Members tab, `app.team_portal_counts` over `app.portal_people` since 1160: people with
  active course access or group membership, and the team's own portal profiles, shown as "incl. N team"; the same number
  as the portal's Members chip and About card), active this week (of those, who opened the portal or a lesson, or posted
  or commented, in 7 days), courses and average completion, **Needs attention** (waiting
  posts, join requests, submitted assignments, top-level lesson comments by a member with no team reply) and the
  set-up list (a published course, a live community, a team post in the main community, a first member). Branding and
  the portal domain join the list in Phases 3 and 4.
- **Courses** (`learning/courses`) and **Community** (`learning/community`): the old list pages; a course, group or
  post keeps its own header and tabs (the area's header shows on the tab pages only, `learning-nav.tsx`).
- **Members & access** (`learning/members`, core `listPortalMembers`): every contact with active course access or an
  active group membership, with groups, courses (lessons done of total), average progress, last active (latest of the
  enrolments' `last_seen_at` and their posts and comments) and role (Member, Team, Blocked). Filters: search, group,
  course, role, not started, inactive 30 days. The database filters, sorts and picks the page (100 people,
  `PORTAL_MEMBERS_PAGE`, `?page=`); only those people's details are read, and the count above the table is of everyone the filters
  match. Ticks and "Select everyone shown" are for the page on screen. Bulk actions as the person (RLS): give a course
  (`giveCourseToContacts`, source `manual`), add to a group (`addContactsToGroup`), send sign-in links (at most 100,
  `emailPortalSignIn`: `app.student_lookup` decides who gets one), remove or remove and block (`app.remove_member`, one
  transaction). **Add people**: pasted addresses or a CSV (`parsePeopleList`: one per line, a name before or after,
  header and blank lines skipped), matched to contacts by email or added (`addPeopleToPortal`), up to 500. Remove member
  on each row and the Blocked card as elsewhere.
- **Settings** (account admins with Community): member chat, post approval per space, and how points and levels work.

A tab that fails to load shows `learning/error.tsx` under the area's tabs: a message ("busy" when the database was) and
**Retry**, which asks the server again. There is no `loading.tsx` (docs/ARCHITECTURE.md "No loading screens in the app").

Old addresses `/s/<sub>/courses…` and `/s/<sub>/community…` redirect (307, query kept) to `/s/<sub>/learning/…`
(`next.config.ts` `redirects()`), so links in emails, help articles and the MCP keep working; the app and the MCP now
build the new addresses.

## Remove a member

For someone who breaks the rules (abuse, spam): **Remove member** takes them out of every course and every community
and group in the account in one confirm, whatever gave the access (a payment, the team, an automation, a bundle,
joining a group), without a refund.

- Where: the course's **Students** tab and the community's **Members** tab (a row's **Remove member**), the contact
  page's **Courses and communities** card, and the MCP tools `remove_member`, `unblock_member`, `list_blocked_members`.
- Who: people with **Edit courses and give access** and **Moderate the community** (`app.remove_member` checks both
  with `app.can`; the buttons show only to them).
- What it does (`app.remove_member`, 0928): every active `course_enrollments` row becomes `revoked` and every
  `community_members` row `removed`, `paused_subscription_id` is cleared (a failed subscription paid again doesn't give
  it back), join requests are deleted and a contact note says what was removed and that nothing was refunded. The
  usual "access removed" automations run. Nothing is refunded, no subscription is cancelled (cancel it in Payments),
  posts and comments stay, and the team's own access (source `team`) is never touched.
- **Block from rejoining** (on by default in the dialog): sets `contacts.portal_blocked_at` / `portal_blocked_by`
  (0927). The `member_access_guard` trigger then keeps any grant from giving access: for a signed-in person (the app,
  the MCP connector) it's an error ("Unblock them first", SQLSTATE `P0B01`, shown by `runAction` and the MCP tools);
  for everything else (payments, automations, bundles, a subscription paid again, joining a group) the row is kept
  without access so the purchase stays on record and nothing fails. Join requests from a blocked contact are dropped.
  A team member's own portal profile can't be blocked (change their access in Settings → Team).
- **Unblock** (`app.unblock_member`): on the contact page, and in the **Blocked** card on the Students and Members tabs.
  Nothing is given back by itself; the team, a purchase or an automation can give access again. A note is added.
- Only the two functions change the block (the `contacts_block_guard` trigger refuses anything else).
- Code: `packages/core/src/member-block.ts`, `apps/web/src/app/s/[subAccountId]/member-actions.ts`,
  `RemoveMemberButton`, `BlockedMembersCard`; tests in `packages/db/test/member-block.test.ts`.

## Preview as member

**Preview** on a student's row (course → Students) or a member's row (community → Members) opens the portal as that
person sees it, on the course or community, with a bar at the bottom: "Preview as member … Nothing you do here is saved
or sent" and **Exit preview** (back to the list). It lasts 2 hours.

- Read only: the preview has its own signed cookie (`asr_learn_preview`, a 5-part token with its own signing prefix,
  `signStudentPreviewToken`), so it never works as the student's session. While it's there, `currentStudent` returns
  nothing, so every portal action (posting, liking, completing a lesson, quizzes, chat) does nothing; the pages read
  through `portalTx`, which rolls the transaction back (`withServiceRolledBack`), so "last seen", notifications read and
  the like aren't recorded.
- Minted by `startPortalPreview` (`apps/web/src/lib/learn-preview.ts`) after the module check and the team member's own
  read of the contact (RLS). Signing in for real ends a preview in that browser.
- **View as** (the Circle and Mighty Networks pattern), at the top of Courses & Community next to **Open member portal**:
  search members by name or email (`viewAsSearchAction`: `listPortalMembers` as the team member, RLS, up to 8) and
  **View** one, or **Preview as a new member who has nothing**. That one previews no contact (`PREVIEW_NEW_MEMBER`, the
  all-zero id): every portal read finds nothing, so it shows what someone signed in with nothing bought sees (locked
  courses with prices, groups they can join) and nothing is created; the bar says "Preview as a new member". **Exit
  preview** goes back to Courses & Community.
- **In the portal's header** (the eye, `_ui/preview-as.tsx`, `preview-actions.ts`): the team opens the feed or the
  leaderboard as a normal member in one click (`normalPortalMember`: not the team, no role, with points, most recently
  active), as someone brand new, or as a member they search for. Same cookie, checks and read-only rules; Exit preview
  comes back to that page. Shown only to people signed in to the app (`teamPortalLogin`), so not on a portal's own domain.
- **Before the first member**, "A normal member" is a **sample member** who sees what a buyer of the portal's **lowest paid
  tier** sees on every page: the feed and its channels, that tier's groups and courses, My journey, Rewards, Apps (mini apps
  run; what they save is dropped). Which tier: the lowest one an active product sells, else the lowest tier; without tiers,
  the cheapest product that opens a course or group, else the published courses nothing sells (`readSampleAccess`,
  `packages/core/src/community-sample-access.ts`). Points, level, streak, badges and points log are made up from the
  portal's own levels, badges and rules (`community-sample-member.ts`). Drafts stay hidden and higher tiers locked, as for a
  buyer; the welcome and guidelines pop-ups are left out (closing them isn't saved, so they'd be back on every page).
  - **Nothing is ever saved.** The id (`sampleMemberId`, one per portal) belongs to no saved contact. For each read,
    `portalTx` opens a transaction, adds the sample member as the signed-in team member (their verified claims, RLS), reads
    the page as the portal does and **always rolls back** (`withStandInRolledBack` in `packages/db/src/client.ts`). So it
    can't reach member lists, counts, leaderboards, automations or messages; inside the preview it sees itself, as a first
    buyer would.
  - A team member who may not add contacts, or give a tier or points, sees less of it: without Contacts the pages show what
    someone without access sees, with the made-up progress.
  - Buttons that write (post, like, complete) still do nothing, like in every preview.

All portal reads and writes go through `app.student_*` functions (SECURITY DEFINER, callable only by `app_service`)
after the server checks the signed student session.

## Course builder

The Content tab of a course (`content-editor.tsx`) is a drag and drop builder (dnd-kit, already used by pipelines):

- Modules and lessons are dragged by a handle (`touch-none`, so a finger drag on a phone moves the item instead of
  scrolling the page; the keyboard works too: Space, arrows, Space). A lesson can be dropped into another module, also an
  empty or collapsed one. After each drop the whole order is saved at once (`reorderCourse`): every module in order, each
  with all its lessons. A layout that doesn't list exactly the course's modules and lessons (the page was stale) is
  refused with "The course changed since this page loaded", so nothing is lost.
- Modules collapse and expand (remembered per course in the browser's localStorage); collapsed modules show their lesson
  count.
- Each lesson shows a type icon: video, quiz, assignment, downloads or text, in that order of precedence.
- **Duplicate lesson** (`duplicateLesson`) inserts a copy right below, named "… (copy)", with the video, thumbnail, notes,
  downloads, quiz, assignment and free preview. **Import lesson** (`importLesson`, `listImportableLessons`, at most 1,000
  offered) copies a lesson from another course in the same account to the end of a module. Progress, comments and
  submissions are never copied.
- MCP: `set_course_order`, `duplicate_lesson`, `import_lesson` (and `move_course_content` for one step up or down).
- MCP, one module or lesson at a time by id: `create_module`, `update_module`, `create_lesson`, `update_lesson` (rename,
  drip, module image, video, text, thumbnail, downloads, quiz, assignment, free preview). `create_course` and
  `update_course` match modules and lessons by title, so they add or update but can't rename. A Library file id
  (`video_library_file_id`, `thumbnail_library_file_id`) becomes the file's public address (`libraryMediaUrl`: public
  images and videos of the account only, read as the person).
- A lesson's downloads can be web links or Library files: see "Library files as downloads".

## Lesson thumbnails

A lesson can have an optional thumbnail (`course_lessons.thumbnail_url`, 0942: an https link of at most 1,000
characters, checked by the table too). The lesson form has **Upload** (`ImageUploadButton`: the image goes into the
Library's "LMS banners" folder with the person's own session and Library checks, as every image upload does) and **Add
from Library**. The portal's lesson list shows it beside the lesson (`app.student_course` returns each lesson's
`thumbnail_url`, 0943); lessons without one look as before. Duplicating a lesson or a course copies it. MCP: a lesson's
`thumbnail_url` in `create_course` / `update_course` (`""` removes it); `get_course` returns `thumbnailUrl`.

**Use the video's thumbnail** (next to Upload and Add from Library, once the lesson's video link is YouTube or Vimeo) fills
the thumbnail from the video itself. YouTube's image (`https://img.youtube.com/vi/<id>/hqdefault.jpg`) is built in the
browser (`youtubeThumbnail` in `@asr/core/course-video`); Vimeo's comes from Vimeo's public oEmbed on the server
(`videoThumbnailAction` → `vimeoThumbnail`: 5-second timeout, no redirects, only an `https://i.vimeocdn.com/` image is
accepted). The link is only put in the field: nothing is saved until **Save lesson**. Other video hosts show no button.
For MCP, pass YouTube's image address as `thumbnail_url`.

## Module images

A module can have an optional image too (`course_modules.thumbnail_url`, 0947, the same https and length check). In the
course editor each module row has an image button (**Image for [module]**) that opens a small dialog with **Image link**,
**Upload** (Library "LMS banners" folder), **Add from Library**, **Save image** and **Remove image**; the row shows a small
copy once set. In the portal the image is the module's header, between the module's title and its lessons
(`app.student_course` returns each module's `thumbnail_url`, 0948). Clicking it (or Enter / Space) opens the module's first
open lesson that isn't completed, or its first open lesson once they all are (`firstLessonToOpen`); a module with no open
lesson (not opened yet, or waiting on lessons in order or a points reward) shows it as a plain picture. Duplicating a course copies it. MCP: a module's
`thumbnail_url` in `create_course` / `update_course` (`""` removes it); `get_course` returns it as `thumbnailUrl`.
1280×720 (16:9) works best for both.

The course cover image field has the same **Upload** button (`MediaUrlInput upload="lms_banners"`).

## Build with AI

Courses → **Build with AI** (people who can manage courses) plans a whole course from a sentence, for example "Spoken
English for job interviews: introductions, common questions, body language and mock interviews". It runs on the client
account's own AI key (Settings → AI; one AI request from the plan, billed to their Claude, ChatGPT, Grok or
OpenRouter account), so a teammate without Funnels & Websites (where the key lives) is asked to go to an admin.

- The AI writes the title, a short description, modules in learning order and their lessons. Each lesson gets notes the
  coach records from and students read under the video: the goal, talking points and one action, with
  `[placeholders]` for the coach's own stories, prices or links (it's told never to invent them).
- Checks: a title, at least one module, no empty module, at most 10 modules and 50 lessons. If a check fails, the
  problem is sent back once; if that fails too, nothing is saved.
- It's saved as a **draft** course (nothing for students yet) and opens in the course editor to add videos, quizzes and
  a cover, then publish.

Code: `packages/core/src/course-ai.ts` (`buildCourseWithAi`, `checkAiCourse`), the dialog in
`apps/web/src/app/s/[subAccountId]/courses/build-with-ai.tsx`.

## Drip and lessons in order

Each module opens either **days after enrolling** (0 = straight away) or **on a date** (the module row's "Opens"
picker in the Content tab): a date opens it at midnight in the account's time zone for everyone, whenever they
enrolled, which suits cohorts and live launches. Students see "Opens on …" with a lock until then.

**Lessons in order** (course Settings) opens each lesson only once every lesson before it (modules, then lessons, in
their order) is complete; a required quiz or assignment has to be passed or approved first. The portal shows the
later lessons locked and "Complete this lesson to open the next one". Un-completing a lesson closes the ones after
it again; turning the setting off opens everything that has dripped.

- `course_modules.drip_on` (date) and `courses.lessons_in_order` (migration 0424). `app.module_unlock_at` works out
  when a module opens; `app.student_lesson_open(enrollment, lesson)` (server only) applies both rules, and
  `student_course` (each lesson's `open`), `student_lesson`, `student_set_progress`, `student_submit_quiz`,
  `student_submit_assignment` and `student_comment_enrollment` all use it (migration 0425).
- AI connector: `create_course` takes `lessons_in_order`, and modules take `drip_on: "YYYY-MM-DD"` (null goes back to
  `drip_days`).

### When a module opens

When a module opens for a member by drip (days after enrolling, or on its date), the member hears about it:

- **Bell**: "A new module is open in <course>: <module>" for 30 days, linking to the course (`'unlock'` items in
  `app.student_notifications`; worked out from enrolments and drip, nothing stored).
- **Email** from the client's own email, once per member and module: "New in <course>: <module>" with the number of
  lessons and a link to the course on the portal's address. The jobs tick (`runModuleUnlockEmails` in
  `packages/core/src/module-unlocks.ts`) asks `app.module_unlocks_due` for modules that opened in the last 2 days, and
  records each send with `app.module_unlock_mark` in `module_unlock_notices` (team-readable, written only by the jobs
  runner). Modules open from the start (drip 0, or a date before the member enrolled) and modules without lessons
  never count. Only for published courses, members with an email who haven't unsubscribed, aren't blocked from the
  portal and aren't team members.
- Members turn the email off in **My account** ("Email me when a new module of my course opens";
  `member_profiles.notify_unlocks`, `app.student_save_notify_unlocks`, audited). The team turns it off per course:
  Settings → **Tell members when a module opens** (`courses.unlock_emails`, on by default; MCP `unlock_emails`).
- No push: push notifications are for team members' devices only, so members get the bell and the email.
- Migrations 0994 (table and columns) and 0995 (RLS, functions; additive).

## Progress

The course's **Progress** tab (GHL's course analytics): students with access now, how many **started** (finished at
least one lesson), how many **finished** every lesson, and the **average progress**; then every lesson in course order
with how many of those students finished it and the share, so a big drop shows where students stop. Students whose
access was removed or ended don't count. Code: `courseProgress` in `packages/core/src/courses.ts` (read as the signed-in
person: Courses module). MCP: `get_course_progress` (with quiz results; docs/MCP-TOOLS.md "Progress and quiz results").

## Unlock at a level

GHL / Skool-style gamification: course **Settings → Who gets this course → At a community level** (Off, or level 2 to 9). Members of
the portal whose all-time community level (docs/COMMUNITY.md "Points and levels": posts, comments, likes on their
posts and finished lessons) has reached it open the course themselves, free:

- **Learning** shows "Free at level N" on the course (with the price under it when it's also on sale), or "Unlock
  free: you've reached level N" once they're there.
- The locked course page shows how many points they still need (with a link to the leaderboard), or an **Unlock this
  course** button. Pressing it adds their access with source `level`; from there it works like any other access (the
  course's group, "Course access granted" automations, bundles).
- A course the contact had before (access the team removed, or that ended) isn't offered this way again.
- `courses.unlock_level` (2-9, migration 0428). `app.student_level_unlocks` (points, level and the courses on offer)
  and `app.student_unlock_course` (checks the level again and adds the enrollment) are portal-server only (migration
  0429). AI connector: `create_course` / `update_course` take `unlock_level` (null turns it off).

## Quizzes

Any lesson can have a quiz (lesson editor → **Quiz**):

- Up to 30 questions, each with 2–8 answers. Tick one right answer, or several for a "pick all that apply" question.
- **Pass mark** (default 70%).
- **Must pass to complete the lesson**: when on, the "Mark as complete" button is replaced by the quiz, and passing
  completes the lesson. Without it, passing also completes the lesson, but students can still mark it complete.
- **Write questions with AI** (GoHighLevel's AI quiz generator): the account's own AI key writes 5 multiple-choice
  questions from the lesson's title and notes, skipping ones the quiz already asks. They're added to the quiz (a blank
  starter question is replaced) for the person to check and change before **Save lesson**; nothing is saved by the AI.
  Each question goes through the same check as the editor, and ones that don't fit are dropped
  (`writeQuizQuestions` in `@asr/core/quiz-ai`, `writeQuizQuestionsAction`; counts as an AI request of the plan, feature
  `quiz_questions`).

How it works:

- The quiz is stored on the lesson (`course_lessons.quiz`, checked by `quizSchema` in `@asr/core/course-quiz`).
- Students never receive the right answers: `app.student_quiz` (used by `app.student_lesson`) sends only the questions,
  answers, whether a question has several right answers, the pass mark, the number of tries and the best result.
- `app.student_submit_quiz` grades on the server. A question is right only when the chosen answers are exactly the right
  ones. It saves the attempt in `quiz_attempts` (score, passed, cleaned answers), marks the lesson complete on a pass,
  and returns the score and which questions were wrong (not the right answers). At most 20 tries per lesson a day.
- `app.student_set_progress` refuses to complete a lesson whose required quiz hasn't been passed.
- `quiz_attempts` is read by the team with the courses module (RLS) and written only by the grader; it is audited.
- The course page shows a **Quiz results** tab once a lesson has a quiz: each student's best score per quiz, the
  number of tries, whether they passed and when they last tried.

Changing a quiz later keeps past attempts and completions as they were.

## Assignments

Any lesson can have an assignment (lesson editor → **Add assignment**): a written task ("Write down your last three
cycle lengths"), up to 2,000 characters. Students write their answer under the lesson in the portal and press
**Hand in**. The team reviews answers on the course's **Assignments** tab (shown once a lesson has one), waiting
answers first: **Approve**, or **Ask for changes** with feedback the student sees. Answers are written (up to
10,000 characters) and, when the lesson allows it, can carry files ("Files" below).

- **Must be approved to complete the lesson**: when on, "Mark as complete" is replaced by a note, and approving the
  answer completes the lesson. Without it, approving also completes the lesson, but students can still mark it
  complete themselves.
- An answer can be handed in again only after the team asks for changes (it goes back to "Waiting for review" and
  the last feedback stays for context). Once approved it's locked.
- The bell tells the student when the team approved their answer or asked for changes (docs/COMMUNITY.md
  "Notifications").
- The team hears about new answers ("When an answer comes in" below).

How it works:

- The task is stored on the lesson (`course_lessons.assignment`, checked by `assignmentSchema` in
  `@asr/core/course-assignment`); answers in `assignment_submissions`, one per student and lesson (migrations
  0380/0383).
- Students hand in through `app.student_submit_assignment` (portal, `withService` after the signed session), which
  checks they can open the lesson; `app.student_lesson` returns the task, their answer and the review
  (`app.student_assignment`), and `app.student_set_progress` refuses to complete a lesson whose required assignment
  isn't approved.
- The team (courses module) reads answers through RLS. With "Edit courses" they can change only the review: the
  `status` and `feedback` columns are the only ones `authenticated` may update. `app.assignment_review_guard()`
  allows only "approved" or "changes", records who reviewed it and when, and adds the lesson's completion on
  approval. Answers are audited.
- AI connector: `create_course` lessons take `assignment: { prompt, required }` (null removes it).

### Files

**Students can attach files** (lesson editor, under the assignment; `assignment.files`) lets students add up to 3 files
to their answer: PDF, Word (DOCX), Excel (XLSX), PowerPoint (PPTX) or photos (JPG, PNG, WebP or GIF; the picker doesn't offer HEIC, so iPhones send a JPEG),
10 MB each. With files the written answer may be empty. On a hand-in after "Needs changes" they keep, remove or add files.
The team downloads them from the Assignments tab; the student from their answer in the portal.

How it works (migration 1009, `packages/core/src/assignment-files.ts`):

- Files live in the private Storage bucket `assignment-files` under `<account>/<contact>/<random>.<ext>`; the answer
  lists them in `assignment_submissions.files` (`{ path, name, size, type }`, at most 3).
- Portal students have no Supabase session and requests on Vercel stop at 4.5 MB, so the server (server key, CLAUDE.md
  exception) makes a one-time upload address per file, only after the signed student session and their own read of
  the lesson (`app.student_lesson`) showed the assignment takes files and can be handed in; the browser sends the file
  straight to Storage (which holds it to 10 MB and the bucket's types).
- On **Hand in** the server reads each new file back and checks its bytes (`checkLibraryDocument`: PDF, or DOCX / XLSX
  / PPTX without macros, matching the name's type); photos are re-encoded as WebP (at most 2400 px, metadata such as
  GPS removed) and the upload removed. Anything else is removed and refused. Then
  `app.student_submit_assignment(sub, contact, lesson, answer, files)` checks again that each file is in the student's
  own folder with a known type and size, that the lesson takes files, and that there are at most 3; it returns the
  earlier files the answer dropped, which the server deletes. If the hand-in is refused, the new files are deleted.
- The team reads files through storage RLS (`app.has_module(<account>, 'courses')`, like the answers) with one-minute
  signed links (`/s/<sub>/learning/courses/<course>/assignment-file`); nobody signed in can add, change or remove files,
  and `authenticated` can't update `files`. Students open theirs through `/learn/<sub>/assignment-file`, a 10-minute
  signed link made with the server key after their own read of the lesson listed the file. In "Preview as member" the
  files are listed but not opened.
- The jobs tick's file purge (`app.orphan_storage_files`) also deletes assignment files a day old that no answer lists
  (a dropped upload, or the answer went with its lesson, course, student or account).

### When an answer comes in

- **Alerts**: when a student hands in an answer (or hands it in again after "Ask for changes"), the people who review
  answers get an alert in the app's bell, on their devices if they turned on notifications (docs/PUSH.md) and by email:
  "Priya Shah handed in an assignment", "'Your cycle' in Conceive Naturally is waiting for review", opening the course's
  Assignments tab. Reviewers are the client account's team members with "Edit courses" and agency staff assigned to the
  account with it (docs/PUSH.md "Who gets an account's alerts"). One unread alert per course and person: more answers to the same course don't add alerts
  until they've opened it.
- **Automations**: two triggers, **Assignment handed in** (`assignment_submitted`, a course or any) and **Assignment
  reviewed** (`assignment_reviewed`, a course or any, approved / changes asked / either). Steps can use
  `{{assignment.lesson}}`, `{{assignment.course}}`, `{{assignment.result}}` (waiting for review, approved, changes
  requested) and `{{assignment.feedback}}`. A feedback edit without a new review doesn't start "reviewed" again.
- Team members' own answers (their portal identity, team access) never alert or start automations; previews roll back.

How it works (migration 1150): the `assignment_activity` trigger on `assignment_submissions` (after insert, or an
update of `status`) adds the `assignment_submitted` alert (`team_notifications`, which the tick pushes and emails) and
starts the matching active automations directly, like "Watched X% of a lesson's video" (the run's `context` has
`submissionId`, `lessonId` and `courseId`). `app.workflow_assignment_context` fills `{{assignment.*}}` for the runner
(the run's answer, else the contact's latest).

The AI connector lists answers (with their files' names, sizes and types) and reviews them:
`list_assignment_submissions`, `review_assignment` (docs/MCP-TOOLS.md).

## Completing with the video

Course Settings → **Lessons with a video** (GHL's "complete the lesson when the video ends"):

- **Students mark them complete** (the default): as before, the student presses **Mark as complete**.
- **Complete when the video ends**: when the lesson's video plays to the end, the lesson is marked complete (and with
  lessons in order the next one opens). **Mark as complete** is still there.
- **Watch to the end, then mark complete**: the button shows once the video has played to the end; before that the
  lesson says "Watch the video to the end to complete this lesson."

Only players that report the end follow the setting: YouTube links (the wrapped player), video files (.mp4 and the
like) and Google Drive links (played as a file; see "Google Drive videos" below). Vimeo, Loom and Bunny lessons, lessons with only a link, and lessons without a video work as
"Students mark them complete". A required quiz or assignment still decides when the lesson completes. The end is
reported by the student's browser, so this guides students rather than proving they watched; the team can still see
and change progress.

- Stored as `courses.video_completion` (`manual` / `auto` / `required`, migration 0616); `app.student_course` returns it
  (0617). Completing goes through the same `app.student_set_progress` as the button.
- AI connector: `create_course` / `update_course` take `video_completion`.

## Picking up where they left off

Lesson videos pick up where the student stopped watching (GHL memberships "resume video"). While a YouTube video,
video file or Google Drive video plays, the portal saves the student's place about every 15 seconds (`lesson_video_positions`, written only
by `app.student_save_video_position` through the student portal, after the signed student session is checked). Next
time the lesson opens, the player starts there and the lesson says "Picks up at 2:05, where you left off." A place in
the first 10 seconds or the last 15 starts from the beginning, and so does a video watched to the end. The team can
read the positions (courses module); nobody signed in can write them. Vimeo, Loom and Bunny players don't
report their place, so they start from the beginning.

## Watch time

The same saves also record what each member really watched (Courses & Community Phase 5a, 0985/0986):
`lesson_watch_stats`, one row per enrollment and lesson, written only by `app.student_save_video_position`.

- `seconds_watched`: a save up to 25 seconds after the last one, and no further than 2.2 times the real time between them
  plus 3 seconds (2x playback), counts. The time added is never more than the real time between saves. A skip ahead or
  back counts nothing.
- `coverage`: 100 characters, one per hundredth of the video, `1` once played; `percent_watched` is how many are set.
  So half of a 10-minute video watched shows 50% and 5 minutes, and skipping to the end adds only what's played there.
- `sessions` (a new one after 30 minutes without a save; its first save also counts the 15 seconds before it),
  `max_position`, `last_position`, `duration_seconds`, `first_watched_at`, `last_watched_at`.
- **Complete at a share watched** (`courses.complete_at_percent`, 50–100, off by default; 90% suggested, course
  settings and the MCP's `complete_at_percent`): once a video lesson's coverage reaches it, the lesson is completed
  through `app.student_set_progress`, so a required quiz or assignment still has to be passed first.
- The team's own portal identity (contacts with `team_user_id`, enrollments with source `team`) gets no watch stats, and
  a team member's preview rolls back. The team reads the table with Courses (RLS); nobody signed in writes it.

## Portal visits

Every page load of a signed-in member adds to `portal_visits`: one row per contact and day on the account's clock
(`sub_accounts.timezone`), with `first_at`, `last_at` and `page_views` (`app.student_portal_visit`, from `portalFor` in
the portal through `recordPortalVisit`, in its own savepoint so it never blocks a page; not in a preview, and not for
the team's own portal identity). That gives last active, active days and visits. The same call stamps
`member_profiles.last_active_at` (at most once a minute) for everyone, the team included: the Members tab's "Online
now" / "Active 2h ago" (docs/COMMUNITY.md "Members tab"). `course_enrollments.last_seen_at` is
still set when a member opens a course. The team reads visits with Courses or Community (RLS).

## Analytics

**Courses & Community → Analytics** (anyone with Courses or Community; Phase 5b). Everything is read as the team member
(RLS), from `packages/core/src/learning-analytics.ts`; the team's own portal identities (`contacts.team_user_id`,
source `team`) are never counted, and previews write nothing.

- **Overview** (`learningOverviewStats`): members (people with a course or in a community, and when they first got in),
  new in the last 30 days against the 30 before, active in the last 7 and 30 days (`portal_visits`), average course
  completion, members who visited and member posts and comments each week for 12 weeks (weeks start on Monday on the
  account's clock), and a weekday × hour heatmap of visits, posts, comments and completed lessons in the last 90 days.
- **Courses** (Courses only; `courseAnalytics`): per course students, started, completed, completion rate, average
  progress, average time to complete (getting the course to the last lesson done), and new students and completions in
  the last 30 days against the 30 before. Then, for the course picked (`courseWatchReport`): students by completion band
  (0%, 1–25%, 26–50%, 51–75%, 76–99%, 100%), and per lesson completions (the drop-off), viewers, average share watched,
  how many watched 25%, 50%, 75% and 95%+, and minutes per viewer; and a lesson's retention curve, the share of viewers
  who watched each hundredth of its video (`lessonRetention`, from the coverage maps in "Watch time").
- **Export lesson progress** (on a course, `learning/analytics/export?course=`, `courseLessonProgress`): a CSV with one
  row per student with access now (not the team) and one column per lesson, "Done <date>" or "<n>% watched". Streamed
  in batches of 500, up to 10,000 students.

## Members table

**Members & access** (`learning/members`, core `listPortalMembers`, Phase 5c) shows, for each person: groups, courses
(lessons done of total), progress, courses completed (every lesson done), modules completed (every lesson in the module
done), lessons completed, watch time (`lesson_watch_stats.seconds_watched`), last active (latest of a portal page load
in `portal_visits`, a course visit, a post or a comment), active days (days in `portal_visits`), posts, comments, likes
received (from other people), community level (the leaderboard's points: 2 a post, 1 a comment, 1 a like received on a post or comment, 1 a
lesson completed; `levelFor`), joined (first course access or group membership) and last post. Course columns need
Courses and community columns need Community (RLS returns nothing without the module, `memberStatsFor`).

- **Columns**: the key ones show first (person, groups, courses, progress, last active, joined, role); **All columns**
  adds every count and is remembered in the browser. On a phone each person is a card.
- **Groups and Courses** stay on one line however many there are: the first one and "+41 more", a button that opens a
  side panel (`member-access-sheet.tsx`) with the person's name and email, every course (progress bar, lessons done,
  **Bundle** or **Team** tag) and every group, and a search box from 8 courses or groups. The rows are sent with only the
  first name and the count of each; the panel reads that one person's lists when it opens (`memberAccessAction`, core
  `portalMemberAccess`, as the person: RLS, the community in view).
- **Sort** by clicking Person, Progress, Lessons, Watch time, Last active, Active days, Posts (posts and comments),
  Level, Joined (`?sort=&dir=`, a link so it works without JavaScript); names go A to Z and everything else highest
  first by default, and empty values go last either way.
- **Filters**: search, group, course, role, the date they joined (docs/DATE-RANGES.md), and the quick filters **Not started** and **Inactive 30 days**.
- **Export CSV** (`learning/members/export`): everyone matching the filters, in the same order, with every column
  (watch time in minutes, dates in the account's time zone). Streamed in batches of 500, up to 10,000 people; the page
  itself shows 100 a page. It downloads straight away rather than emailing a link (as the contacts export does).
- **MCP**: `list_learning_members` returns the same table with the same filters and sort.

## Member detail

A person's name in the Members table, or **Learning** on the contact page's "Courses and communities" card, opens
`learning/members/<contact>` (core `memberLearning` in `packages/core/src/member-learning.ts`, read as the team member:
course parts need Courses, community parts Community):

- Tiles: courses, lessons completed, watch time, active days (and the last portal visit), and level with points to the
  next one.
- Each course they have now: when they got it and how (team access is marked), lessons done of total, the completion
  date, watch time and the certificate's code; then module by module (done of total) and lesson by lesson: completed
  date, % of the video watched and minutes, the best quiz score (passed, tries) and the latest assignment status.
- Community: their groups (since when), and their posts and comments with dates, newest first (the latest 50 of each),
  each linking to the post.
- **Team actions** (people with "Edit courses and give access"; `app.team_lesson_progress`, `app.team_reset_course`,
  0987): **Mark complete** on a lesson (a required quiz or assignment is skipped: the team decides; the usual
  "completed" automations and the certificate follow), **Reset** a lesson (its completion, watch stats and saved video
  position are cleared) and **Reset course** (the same for every lesson; quiz attempts, assignment submissions and
  certificates are kept). Each writes an `audit_log` row (`team_lesson_complete`, `team_lesson_reset`,
  `team_course_reset`, on the enrollment: `lesson_progress` itself has no audit trigger) and adds a contact note.
- **MCP**: `get_member_learning` (the same data), `set_member_lesson_progress` (`complete` or `reset`) and
  `reset_member_course`.

## Learning automations

Three automation triggers start from what members do in the portal (0988; `packages/db/migrations/0988_learning_automations_fns.sql`).
Team members (the team's own portal identity, contacts with `team_user_id`, team-source access) and previews (rolled
back) never count. Runs are added directly, like "Deal stuck in a stage" (0327), so `app.enroll_contact` is unchanged;
"Allow re-entry" still applies.

- **Member inactive for X days** (`member_inactive`, `courseId` null = any member, `days` 1–365): no portal page load
  (`portal_visits`), finished lesson or watched video for that many days. Getting access (a course, or for "any member"
  a community or group) counts as activity, so someone who never signed in counts from then. Once per quiet spell: the
  run keeps `context.inactiveSince` (the last activity), so a member who comes back and goes quiet again starts it again.
  The jobs tick runs `app.run_member_inactive_triggers()` (up to 200 per automation per run).
- **Watched X% of a lesson's video** (`lesson_watched`, `courseId` null = any course, `percent` 1–100): the
  `lesson_watched` trigger on `lesson_watch_stats` starts it when `percent_watched` goes from below the number to it or
  past it. Coverage only grows, so once per lesson (a team **Reset** clears it). `context` has `lessonId` and
  `percentWatched`.
- **Reached a community level** (`level_reached`, `level` 2–9, the leaderboard's levels): all-time points reach the
  level's points. Only levels reached while the automation is on count (points earned since it was last saved or turned
  on, `workflows.updated_at`), so turning it on doesn't start it for everyone already there. Once per member and level
  (`context.levelReached`). The jobs tick runs `app.run_level_reached_triggers()`.
- The level table (`LEVEL_POINTS`, `POINTS_FOR`, `levelFor`) moved to `packages/core/src/community-levels.ts`, which
  the automation builder imports in the browser.

## Community cover image

The portal's community page has an **About this community** card in its right column (below the feed on phones),
headed "About this community" (h1 on the Community tab, h2 on Members): the portal's name as in the header with the
business address under it (Settings → Account → Business address, read with `app.account_merge_details`; nothing
without one, never the portal's URL), the main community's description, counts and **See members**. Its top is the community's own cover image
(`communities.cover_image_url`, returned by `app.community_feed` as `community.cover_image_url`), shown as an `<img>` at
16:9 with `object-cover`, so any image fills the card without stretching (a square or a wide 4:1 banner is cropped to the
middle). Without a cover (or with a link that isn't https) the card keeps the 80px brand-colour gradient, as before.

The team sets it in the main community's **Settings → Details → Cover image** (the field formerly called "Banner image"):
**Upload** (saved into the Library's "LMS banners" folder), **Add from Library**, or an https link, then **Save details**;
a 16:9 preview shows under the field. Recommended size 1600 × 900, main subject in the middle: the same image also runs
across the top of the feed (docs/COMMUNITY.md "Banner", unless the portal's welcome banner takes its place), where only
its middle band shows. Groups use the same field for the banner across the top of the group.

MCP: `update_community` (or `create_community`) with `cover_image_url` (an https link from `upload_media` or
`pick_library_media`; `""` removes it); `list_communities` returns `coverImageUrl`. No migration: the column and the
feed's field already existed. e2e: `apps/e2e/tests/247-community-about-cover.spec.ts`.

## About page

Signed-out visitors to the portal's home (`/learn/<account>`, or the portal domain's `/`) can see an **About page**
instead of only the sign-in form (0989 / 0990). It's off until the team turns it on: the **main community's** Settings
→ **About page** (Courses & Community → Community → the main community), with an optional description (up to 4,000
characters) and the last 30 days' visits, joins and join requests. MCP: `set_portal_branding` (`about_page`,
`about_text`), `get_portal_branding` (`aboutStats`).

- **What it shows**: the portal's cover, logo, name and tagline (Branding), the description, how many members (people
  with portal access, never the team's own identities), the published courses (cover, lessons, and the prices of the
  products that give access), the published groups (and course groups of published courses), and the next 5 events
  (title, time, length; never the join link). `app.portal_about(sub)`, `app_service` only, returns nothing while the
  page is off, so the old sign-in page shows.
- **Joining** follows the main community's **Joining** setting (Settings → Joining, which until now was for groups only):
  - **Only people you add, or who buy it**: no join form; the page shows the sign-in form only.
  - **Anyone: they enter their name and email…**: first name, last name and email. They become members of the main community (source `join`)
    and get a sign-in link by email.
  - **Anyone can ask; you approve on Members**: the same form plus up to 3 questions. The request waits on the main community's
    Members tab (**Asking to join**, also `list_community_waiting` / `decide_join_request`); approving lets them in and
    emails them a sign-in link.
- `app.portal_join(sub, first, last, email, answers)` (`app_service`, after the server's honeypot and per-IP limit of 5
  joins per 10 minutes) checks the email and the answers, finds the contact the usual way (`app.match_contact`) or adds
  one (source "Community: About page"), and never changes an existing contact. It never says who already has access:
  a member gets the same "check your email" message and a fresh sign-in link. Blocked contacts, the team's own portal
  identities and people removed from the main community get "Joining isn't open right now".
- **Counting**: each signed-out page load with the About page on is a visit; each open join and each request is counted
  by day in `portal_about_stats` (RLS: Courses or Community module to read; only the service functions write).
- Code: `packages/core/src/portal-about.ts`, `apps/web/src/app/learn/[subAccountId]/_ui/about.tsx`,
  `joinCommunityAction` in `apps/web/src/app/learn/[subAccountId]/actions.ts`.

## Invite links

The main community and groups without a course can have **invite links** (1002 / 1003): Settings → **Invite links** on
the space (account owners, admins and the agency's team; RLS `app.can_manage_sub_account`). Each link has an optional
name only the team sees, an optional last day (end of that day in the account's time zone), an optional most joins
(1–100,000), a running count of joins, and **Turn off** / **Turn on** and **Delete**. A course's group has none: it
comes with its course (a trigger refuses it, 22023). MCP: `list_invite_links`, `create_invite_link`,
`update_invite_link`, `delete_invite_link`.

- **The link** is `<portal>/invite/<token>` (the portal's own address, slug or domain). The token is 32 random hex
  characters made by the database on insert (a trigger also forces `uses` to 0 and `created_by` to the person); the team
  can only change the name, end, most joins and off (column grants).
- **It works even when joining is closed or by request**: whoever has a working link joins straight away (source
  `invite`), and any waiting join request for that space is cleared. A link that is off, past its last day or used up
  shows "This invite link no longer works".
- **Signed out**: first name, last name and email (honeypot and the per-IP limit of 5 tries per 10 minutes, like the
  About page). `app.portal_invite_join` (`app_service`) finds or adds the contact (source "Community: invite link"),
  never changes an existing one, and the person gets a sign-in link by email that opens the space. A member who uses it
  gets the same words and a fresh link. Joining the main community this way also counts as an About page join.
- **Signed in**: one **Join** button (`app.student_invite_join` after the signed student session), then the space opens.
  In "Preview as member" joining is off.
- **Who can't join**: people removed from that space, blocked contacts and the team's own portal identities ("We
  couldn't add you with this link"). Each join counts one use, under a row lock, so the most joins is never passed.
- **Who joined by which link** (1004): each membership made by a link keeps it (`community_members.invite_id`, set by
  `app.invite_admit`; deleting the link keeps the member and clears it). The Members tab shows "invite: <link name>"
  instead of the source, and each link's card lists its latest 3 joins (`recentInviteJoins`, RLS). A guard trigger only
  lets the team point a membership at one of the same space's own links. Each working link also has a QR code button.
- Code: `packages/core/src/community-invites.ts`, `apps/web/src/app/learn/[subAccountId]/invite/[token]/page.tsx`,
  `inviteJoinAction` / `memberInviteJoinAction` in `apps/web/src/app/learn/[subAccountId]/actions.ts`.

## Onboarding

What members see when they first sign in to the portal (0991 / 0992), set on the **main community's** Settings →
**Onboarding** (or MCP `set_portal_branding`: `welcome_popup`, `welcome_title`, `welcome_text`, `guidelines`,
`checklist`). Each part is off until the team turns it on. Members who joined before see it once too.

- **Welcome pop-up**: once per member, over whichever portal page they open first. An optional title and text (without
  its own text, Branding's welcome message; `{first_name}` becomes their first name); without a title it says "Welcome to <business>, <name>!". It closes with
  its button, the cross or Escape (`welcomed_at`).
- **Community guidelines** (up to 4,000 characters): a pop-up that can't be skipped until the member ticks "I've read
  the guidelines…" and accepts (`guidelines_accepted_at`, kept in the activity log). Changing the text sets
  `portal_settings.guidelines_updated_at` (a trigger, `app.portal_guidelines_changed`), so everyone accepted before that
  date sees "Our community guidelines have changed" and accepts again. Saving other fields leaves the date alone.
- **First-week checklist**: a "Your first week" card on the Community tab for 7 days from the first time the member saw
  onboarding (`onboarded_at`): accept the guidelines (when there are some), finish your profile (a bio), introduce
  yourself (a first post), start your first course (a finished lesson or some video watched; only for members with a
  course) and join a live call (only once there's an event in a space they're in; recorded when they open an event's
  link from the portal's Calendar, which now goes through `/calendar/<event>/join` and `app.student_event_join`).
  Items tick off from what they did; the card goes
  away when everything is done, after the week, or when they click **Hide** (`checklist_closed_at`).
- The member's state is on `member_profiles` (new columns, same RLS: the Community module reads them). The portal reads
  it with `app.student_onboarding(sub, contact)` and saves with `app.student_onboarding_done(sub, contact, 'welcome' |
  'guidelines' | 'checklist')`, both `app_service` after the signed student session. The team's own portal identities
  never see it; in "Preview as member" the pop-ups show but nothing is saved.
- Code: `packages/core/src/portal-onboarding.ts`, `apps/web/src/app/learn/[subAccountId]/_ui/onboarding.tsx`,
  `onboardingDoneAction` in `apps/web/src/app/learn/[subAccountId]/actions.ts`, `onboardingAction` in
  `apps/web/src/app/s/[subAccountId]/learning/community/actions.ts`.

## Portal on phones

The portal is built phone-first and should feel like a finished community app at 360–430px wide, without changing the
desktop layout. What every portal page shares (`apps/web/src/app/learn/[subAccountId]/`):

- **One-row header** (`_ui/shell.tsx`, `data-portal-header`, 56px): the logo (or the brand colour's initial) and the
  portal name, cut short with "…" when long, then Search, Notifications (with its unread count) and the member's avatar.
  Nothing in it wraps.
- **Account menu** (`_ui/account-menu.tsx`, "Account menu"): the avatar opens a menu with the member's name and email,
  **My profile** (My account), **Install app** (until installed, "Install the portal as an app"), **Theme** (Light, Dark,
  Match device) and **Sign out**. There is no Profile tab any more; My account is reached from here. The menu and other
  pop-ups (Add to calendar) render inside the portal's theme wrapper (`_ui/portal-root.ts`), so they follow dark mode.
- **The member's own theme**: picking a theme keeps it in a cookie for that portal (`asr_pt_<account>`, a year,
  `_ui/theme.ts`); the layout reads it on the server, so the page never flashes the other theme. Without one, the
  portal's Branding theme applies.
- **Sticky header and tabs**: header and tab row stay at the top on a translucent, blurred background with a hairline
  between them and under the tabs. The open tab has a 3px brand-colour bar; the row scrolls sideways with the swipe hint
  ("Swipe hints").
- **Safe areas**: `viewport-fit=cover`; the header pads for the notch (`env(safe-area-inset-top)`), the footer for the
  home bar and the sides for landscape.
- **Tap targets**: buttons, tabs and links people tap are at least 44px tall (`h-11`); small pills and comment actions
  (Like, Reply, Edit) keep their look and get a larger invisible hit area (`data-tap-row` in `globals.css`). Text fields
  are 16px on phones, so iPhone doesn't zoom in when one is focused.
- **One look for cards and headings** (`_ui/ui.tsx`): `card` (16px radius, hairline ring, faint shadow), `PageTitle`
  (22px title, count, a line under it, actions under the title on phones) and `EmptyState` (an icon on a brand tint, a
  title and one line, an optional button), used by every tab. Avatars without a photo show initials on a colour picked
  from the name (the brand colour for the team).
- **Loading skeletons**: each tab has a `loading.tsx` (`_ui/skeleton.tsx`: feed, grid, list or lesson) so a tap shows the
  page's shape at once instead of the old page.
- **Course player on phones**: a bar above the lesson goes back to the course and jumps to the lesson list ("2/5
  lessons"); Mark as complete, Previous and Next are full-width 44px buttons ("Next lesson" on phones, "Next: <title>"
  from tablet up). Modules with no lessons are left out.
- e2e: `apps/e2e/tests/251-portal-mobile.spec.ts` seeds a full portal and checks every tab (Community, a post, Groups,
  Learning, a course, Calendar, Members, Leaderboard, My account, Notifications, Search and the signed-out About page)
  at 360, 375, 390, 430 and 1280px: nothing past the screen edge, no sideways scroll, the header's size and tap targets,
  the account menu, sticky tabs, the dark theme surviving a reload, and Sign out. With `PORTAL_SHOTS=<folder>` it keeps a
  full-page screenshot of each for review.

## Swipe hints

On a phone, the portal's rows that scroll sideways would otherwise just look cut off. Every such row goes through one
component, `ScrollRow` (`apps/web/src/app/learn/[subAccountId]/_ui/scroll-row.tsx`):

- the tab row under the header (Community, Groups, Learning, Calendar, Members and so on);
- the channel pills above the feed;
- the group chips at the top of Groups (a list down the side on wide screens);
- a group's "Courses in this group" strip.

What it does:

- **Fade and chevron**: a soft fade on each edge that has more to scroll (a CSS mask, so it works on any background), and
  a small round chevron button there. Tapping it scrolls about a page (smoothly, or at once with reduced motion). At an
  end, that side's fade and chevron go. The wrapper carries `data-scroll-row="<name>"`, `data-overflow-start` and
  `data-overflow-end`; the chevrons are labelled "Scroll <tabs | channels | groups | courses> left/right" and are left
  out of the keyboard order, because tabbing through the links scrolls them anyway.
- **The open item in view**: the link with `aria-current="page"` (the open tab, channel or group) is centred when the
  page loads.
- **A one-time nudge**: the first time a row that has more on the right is shown on a device, it slides a little and
  back. `localStorage` `asr-portal-swipe-nudged` lists the rows already nudged. With `prefers-reduced-motion` there is no
  nudge (and none is recorded).
- **Nothing to scroll, nothing shown**: on desktop, or whenever everything fits, there is no fade and no chevron. It
  updates on resize (`ResizeObserver`).

New sideways rows in the portal should use `ScrollRow` too, not their own `overflow-x-auto`. e2e:
`apps/e2e/tests/249-portal-swipe-hint.spec.ts` (375px phone, reduced motion and desktop).

## Portal search

The magnifying glass in the portal's header opens `/learn/<account>/search` (0993): one search across posts, comments,
members, courses and lessons, 2–100 characters, case ignored, up to 10 of each, grouped on one page.

- Only what the member could open anyway (`app.student_search(sub, contact, q)`, `app_service` after the signed
  student session): posts and comments in communities they're in (`app.community_is_member`), members of the portal
  (`app.portal_people`, the Members tab's list, team included and marked "Team"; matched on the name the portal shows:
  first name and last initial, never the rest), published
  courses (marked "Not in your courses yet" without access; drafts never), and lessons of the courses they have
  (`app.course_visible`, so the team's drafts only for the team's own identity).
- `%` and `_` are searched as plain text. Results link to the post (comments too), the Members tab filtered by the
  name, the course, or the lesson (`/c/<course>?l=<lesson>`).
- Code: `packages/core/src/portal-search.ts`, `apps/web/src/app/learn/[subAccountId]/search/page.tsx`.

## Private lesson videos

A lesson's video picked from the Library is a paid file, so members never get its public address (the Library keeps
images and videos in public storage so pages can show them):

- When a member opens the lesson (their signed session is checked and `app.student_lesson`, or
  `app.student_course_preview` for a free preview, returned it), the server gives the player a **signed link valid for
  4 hours** to a **private copy** of the video. One link per lesson open: playing, pausing and seeking use the same link
  (range requests), so the video loads as fast as before. A link copied out of the page stops working after 4 hours.
- The private copy is made the first time the lesson opens, also for videos added to lessons before this: Supabase
  Storage copies it from the public `media` bucket into the private `library` bucket, R2 from the public bucket into
  the private one (CopyObject), both at `<account>/course-videos/<path>`. The bytes never pass through the app. Later
  opens only sign (Supabase: one call; R2: signed on the server, no call). Files of deleted accounts go with the
  account's other files (the jobs tick's purges).
- Only the account's own Library videos are copied (the path's first folder must be the lesson's account). YouTube,
  Vimeo, Loom, Bunny, Google Drive and other links play as they are.
- If a Library video can't be served privately (storage not set up, or the copy failed), the lesson shows no video
  rather than the public address; the error is logged.
- The team's Library file itself keeps its public address (pages may use it). Members only ever see the signed link.
- Code: `packages/core/src/lesson-videos.ts` (`lessonVideoLink`), used by the lesson page
  (`apps/web/src/app/learn/[subAccountId]/c/[courseId]/page.tsx`). Migration 1463 lets the `library` bucket take video
  types. Tests: `packages/core/test/lesson-videos.test.ts`.

## Library files as downloads

A lesson's downloads (bonus PDFs, worksheets, workbooks) can be files in the account's Library as well as web links.
A Library file is kept on the lesson **by its id** (`{ name, file_id }` in `course_lessons.attachments`, next to
`{ name, url }` links), never by an address, so:

- **It never expires and is always gated.** The portal links it to `/learn/<account>/lesson-file?lesson=<id>&file=<id>`.
  Each click: the signed session (or a team member's "Preview as member" session) is checked, then
  `app.student_lesson_files` (app_service only) checks the member's own read of the lesson (an open lesson of a course
  they have, `app.student_lesson`, or a free preview, `app.student_course_preview`), that the lesson lists the file and
  that it is a live file of the **same account's** Library. Only then does the server make a fresh **10-minute signed
  link** with its storage keys (Supabase's secret key or R2's; CLAUDE.md "Files in Storage") and redirect to it (303,
  `no-store`, `no-referrer`). Documents download under the file's current name with its extension
  (`Content-Disposition: attachment`); pictures open in place and show in the lesson like picture links. Signed out:
  401. No access to the lesson: 403. A file no longer in the Library: 404.
- **Renaming or moving it in the Library keeps it working.** The label members see is the lesson's own label, or, when
  left empty, the file's current Library name.
- **Deleting it from the Library** (archived or gone) leaves it out of the lesson in the portal (the lesson still opens)
  and shows **"File deleted from Library"** in the Course Editor, on the lesson's row and on the download, with
  **Replace** (pick another file) and remove. Saving a lesson keeps a deleted file it already had, so the team can save
  other changes first.
- **Only the lesson's own account.** `updateLesson` (`checkLessonFiles`) accepts a new file id only when the person's own
  read (RLS) finds a live file of the lesson's account, never another account's, even one the person can also open; and
  not a video with a public address (MP4, MOV, M4V, WebM): its link would give that address away, so videos go in the
  lesson's video field ("Private lesson videos"). Any other kind of file is fine. `app.student_lesson_files` checks
  the account again, so a lesson row written any other way can't reach another account's file.
- Course Editor: **Add from Library** under Downloads (the picker's `download` kind: the account's live files but
  those videos, picked by id) and **Add link**. Duplicating or importing a lesson within the account keeps its Library files.
- MCP: `create_lesson`, `update_lesson`, `create_course` and `update_course` take `attachments: [{ library_file_id,
  name? }]` next to `{ name, url }` (ids from `list_library`); `get_course` and the lesson tools return each lesson's
  `downloads` with the file's current name, type and `status` (`ok`, or `deleted` with a warning).
- Code: `packages/core/src/lesson-files.ts`, `lesson-images.ts` (`shownAttachments`, `downloadFileName`), the route
  `apps/web/src/app/learn/[subAccountId]/lesson-file/route.ts`. Migration 1486. Tests:
  `packages/core/test/lesson-files.test.ts`, `apps/web/test/mcp-lesson-library-files.test.ts`,
  `apps/e2e/tests/302-lesson-library-downloads.spec.ts`.

## Google Drive videos

A Google Drive link (`/file/d/<id>/view`, `open?id=`, `uc?id=`; `driveFileId` in `packages/core/src/course-video.ts`)
plays in the app's own `<video>` player, straight from Google's download address
(`drive.usercontent.google.com/download?id=<id>&export=download&confirm=t`): no Drive frame, pop-out button or link
out. This works everywhere a video link does: lessons, webinars, page and funnel video sections, the Paid VSL watch
page and project steps. No API key and no proxy: the viewer's browser fetches the file from Google, so the bandwidth is
not on ASR's bill. Under the link field, the editor checks the file (`checkVideoLinkAction`, `checkDriveVideo` in
`packages/core/src/drive-video.ts`: the first byte only) and says whether it plays, isn't shared publicly ("Anyone with
the link", Viewer), isn't a video, or has hit Google's limit.

When Google won't stream the file (not public, or its download limit), the player switches to Drive's own player
(`/file/d/<id>/preview`), which shows Drive's buttons. Not in an evergreen webinar's live session: Drive's player
can't be kept at the session's time or stopped from seeking (it starts at 0:00 with a seek bar), so there the app's
player stays (`LiveFilePlayer` in `apps/web/src/components/video/wrapped-player.tsx`, kept in step by
`liveVideoStep`) and a file that won't play shows "The video can't play right now" with **Try again**, which rejoins
at the session's time. Replays keep Drive's player as the fallback. Limits:
- Google limits how often one file can be downloaded ("Too many users have viewed or downloaded this file recently");
  it usually clears within a day. A busy VSL or webinar can hit it. YouTube unlisted or Bunny suits heavy traffic.
- In Drive's fallback player a locked VSL can't stop skipping, and time on the page counts as watched.
- Drive sends the original file (no smaller versions for slow phones), so keep files small: MP4 (H.264), 720p or
  1080p. `.mov` files may not play in Chrome or on Android.

## Free preview

Tick **Free preview** in the lesson editor to let people try a lesson before buying (the lesson list shows a
"Free preview" badge). When a contact signed in to the portal opens a published course they don't have, the locked
page lists the free lessons under **Watch free** above the price and Pay button; opening one shows its video, notes,
pictures and downloads. Quizzes, assignments, comments and progress stay for students with the course. Anyone with
the course sees free lessons like any other lesson (drip still applies to them).

- Stored as `course_lessons.free_preview` (migration 0422). The portal reads previews through
  `app.student_course_preview(sub, contact, course, lesson)` (migration 0423; server only, `withService` after the
  signed student session), which returns nothing unless the course is published in that account and the contact
  belongs to it, and opens only lessons marked free.
- AI connector: `create_course` lessons take `free_preview: true|false`.

## Certificates

Course → Settings → **Certificate of completion**: turn it on and, optionally, add the name under the signature
("Dr. Nivetha, Founder"; without it the business name is used).

- A student gets a certificate when they have completed every lesson of the course (a required quiz has to be passed to
  complete its lesson). Students who already finished get theirs as soon as certificates are turned on.
- The course player shows "You finished … Well done!" with **View your certificate**.
- The certificate is a page at `/certificate/XXXX-XXXX-XXXX-XXXX` that anyone with the link can open to check it, on
  the app's address or a client's own domain. It shows the student's name, the course, the business (and the agency's
  logo and colour), the date, the signature line and the code, never the student's email or phone. **Print or save as
  PDF** prints an A4 landscape page; **Add to LinkedIn** opens LinkedIn's "Add licence or certification" form already
  filled in.
- The name comes from the contact, so correcting the contact's name corrects the certificate.
- The Students tab shows a **Certificate** column with a link for each student who has one.
- Revoking a student's access hides their certificate page. Undoing a lesson later doesn't take it away. Turning
  certificates off stops new ones; existing ones stay.

How it works: `course_certificates` (one per enrolment, a random 16-character code) is written only by
`app.issue_course_certificate`, which runs after a lesson is completed (trigger on `lesson_progress`), when
certificates are turned on (trigger on `courses`) and from `app.student_certificate` in the student portal. The team
reads the table with the courses module (RLS); it is audited. The public page reads through `app.get_certificate`
(SECURITY DEFINER, granted to `anon`), which returns nothing for an unknown code or revoked access.

## Comments

Students ask questions and comment under each lesson ("Questions and comments" in the course player). Course →
Settings → **Students can comment under lessons** (on by default) turns it off for a course; the team still sees
existing comments.

- Students see everyone's comments on the lesson, newest first, with one level of replies. Names show as in the
  community: first name and last initial, and team members by name with a **Team** badge. Students can delete their own
  comments (a thread's replies go with it). Up to 2,000 characters, 30 comments a day per student.
- Only students with active access who can open the lesson (published course, unlocked module) can read or post.
- The course's **Comments** tab shows the latest 100 threads with the lesson, the student (linked to the contact) and the
  replies. People with "Edit courses" reply as themselves and remove any comment; people who can only open courses read
  them.

How it works: `lesson_comments` (tenant table, audited). Students go through `app.student_lesson_comments`,
`app.student_add_lesson_comment` and `app.student_delete_lesson_comment` (withService, after the signed student session).
The team reads with the courses module (RLS), inserts only as itself (`author_user_id = auth.uid()`, a reply only to a
top-level comment on the same lesson) with `courses.edit`, and deletes with `courses.edit` or its own reply. Comments are
never edited.
- The AI connector lists, answers and removes comments: `list_lesson_comments`, `reply_lesson_comment`,
  `delete_lesson_comment` (docs/MCP-TOOLS.md "Lesson comments").

## Who gets a course

Course → Settings starts with **Who gets this course**: every way members get it, in one place (Courses & Community
Phase 6e). A line at the top sums it up ("Members get it: Cohort A: everyone in it, 7 days after joining · at
community level 3 · buy now"), or says **Private: only people you add, buyers through a link and automations get it**.

- **Everyone in a group**: the groups that give it (below), each **straight away**, **days after joining** (1-365, from
  when the member joined that group) or **on a date** (midnight in the account's time zone), or **Unlocks at a level**
  or **Buy now (shows the price)** in that group.
- **At a community level**: the course's own unlock level ("Unlock at a level" below), saved with **Save level**.
- **Buy now**: the active products that sell the course, with their buy page; without one, a link to create a product.
- **Private**: **Make private** (with a confirmation) stops every group and the level from giving, showing or unlocking
  it (`makeCoursePrivate`, as the person; it checks afterwards that RLS let every row go). People who got it only
  through a group lose it; everyone else keeps it.
- People the team adds on the Students tab, buyers through a payment link, subscriptions and automations always get it.

Scheduled group access: `community_course_access.after_days` / `opens_on` (migration 0996, `included` only, checked).
`app.group_course_opens_at` works out when it opens for a member; joining the group or setting the rule gives it to
members it has already opened for, and the jobs tick's `app.run_group_course_schedule` (`runGroupCourseSchedule`) gives
it to the rest as their day comes: members who reached it in the last 7 days and don't have the course, never back to
someone the team took it from after it opened. Another group counts for "keep it when leaving a group" only once it
has opened for the member. Members who already have it keep it when the opening moves later. The portal's group page
shows "Opens in N days" / "Opens on 3 Feb" (`opens_at` in `app.student_group_courses`). Migration 0997 (additive).
MCP: `set_group_course` takes `mode` `after_days` with `after_days`, or `on_date` with `opens_on`; `make_course_private`.

## Courses in a group

A group can give courses to its members. On the group's page (Courses & Community → Community → the group →
**Courses in this group**), or from the course's **Who gets this course** card, pick how each course comes with the
group:

- **Everyone in the group** (straight away, days after joining, or on a date; "Who gets a course" above): every active
  member of the group is enrolled while they are in the group, with source `group`. Leaving or being removed from the
  group takes away only that access: a course they bought, were added to by the team, got from an automation, a bundle
  or another group that gives it stays.
- **Unlocks at level N** (2 to 9): members of the group get it when they reach that community level (the same unlock as
  a course's own "Unlock at a community level").
- **Buy now (shows the price)**: the course shows in the group with its price, and members buy it as usual.

The group's own course (the one the group was made for) can't be added. Members see the courses on the group's page in
the portal under **Courses in this group**: "Open" when they have it, "Unlocks at level N", or the price. Team members
in the group (source `team`) get nothing from it, they already have every course.

How it works: `community_course_access` (tenant table, audited; RLS: read with the community or courses module, write
with `courses.edit` and `community.moderate`; a `BEFORE` trigger blocks the group's own course with 22023). Triggers on
`community_members` (`group_courses`) and on `community_course_access` grant `group`-source enrolments for "included"
courses and revoke them when the member leaves or the course is taken out, unless another active "included" group or an
active bundle still gives the course. `app.grant_course` and adding a student by email turn a `group` enrolment into
their own source, like bundles. Level unlocks go through `app.student_level_unlocks` / `app.student_unlock_course`, and
the portal reads `app.student_group_courses` (withService, after the signed session). MCP: `list_group_courses`,
`set_group_course`.

## Bundles

A bundle sells several courses as one. Make a course (it can have its own lessons, or none), then Course → Settings →
**Bundle** and tick the courses it includes. Sell it like any course: link a product to it, give it with an automation,
or add students by email.

- Anyone with active access to the bundle, however they got it, gets every included course. Adding a course to the
  bundle gives it to the bundle's current students; removing one takes it away from those who had it only through
  the bundle.
- When access to the bundle ends (revoked, refunded, subscription ended), the included courses that only the bundle gave
  are revoked too. A course the student also bought, was added to by the team, got from an automation or through another
  bundle stays. Buying or being added to a course they already had through a bundle makes that access their own.
- No bundles inside bundles: a course in a bundle can't be a bundle, and a bundle can't be in another bundle. Up to 50
  courses in a bundle.
- In the portal, a bundle's card says "Bundle · N courses", and its page shows the included courses (published only)
  with each one's progress, above its own lessons if it has any. A locked bundle lists what it includes next to the
  price.
- Deleting a bundle course leaves students the included courses they already have. Certificates are per course, so a
  bundle with no lessons of its own never issues one.

How it works: `course_bundle_items` (tenant table, audited; RLS: read with the courses module, write with
`courses.edit`). Access is handled in the database, so every way of giving or ending access works the same: an
`AFTER INSERT OR UPDATE OF status` trigger on `course_enrollments` grants included courses with source `bundle` (only
new or revoked enrolments become `bundle` ones) and revokes `bundle`-source enrolments when the bundle's ends, unless
another active bundle includes the course; a trigger on `course_bundle_items` does the same when items are added or
removed, and a `BEFORE` trigger blocks nesting (23514). `app.grant_course` (payments, automations) and adding a student
by email turn an existing `bundle` enrolment into their own source. The portal reads `app.student_bundles` (withService).
