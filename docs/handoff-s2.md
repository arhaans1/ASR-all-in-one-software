# Handoff: build session 2 (S2)

Short state of the second parallel build session, for whoever picks it up next.

## Rules this session works under
- Own branches only (`claude/<topic>-<timestamp>`), rebase on `origin/main` before each PR, small PRs,
  squash-merge on green CI (`check` + `e2e`). Draft PR → `.../pulls/N/ccr/ready_for_review` → merge.
- **Migrations: 0300–0349 only** (the other session uses numbers below 0300). Used: 0300, 0301.
- **Apply each of this session's migrations to prod (`uizmnieoaojzckutudtt`) as soon as its PR merges**, with
  Supabase `apply_migration` (name = the file name without `.sql`, the file's SQL as is), then check that it matches the
  repo: `md5(pg_get_functiondef(...))` and grants on prod against a database freshly migrated from the repo (the e2e
  server's `asr_e2e` after a restart). Prod records migrations only in Supabase's list; `drizzle.__drizzle_migrations`
  stopped at 0273, so don't add rows there.
- **Don't touch WhatsApp code** (the other session owns it: `whatsapp*`, `wa-*`, `apps/worker`, QR numbers).
- Never buy anything or upgrade a paid plan.
- Vercel prod deploys are capped until about 16:35 IST on 6 Dec 2026: **batch merges** (each merge to
  main deploys).
- Follow `CLAUDE.md` (RLS via `withUser`, logic in `packages/core`, `runAction`, checks before commit).

## Done (merged)
| PR | What |
|---|---|
| #202 | Calendars: Calendar view (month / week / day) and Appointment list |
| #203 | Forms: opt-in popup clicks no longer miss (status shown inside the field); one Name field → first + last name |
| #204 | Conversations: Email offered with built-in email (`canSendEmail`), booking notifications card too |
| #205 | Agencies: same name as another agency no longer blocks sign-up (slug gets `-2`, `-3` …) |
| #206 | Mobile pass: no sideways scrolling (scroll boxes `position: relative`, `select { max-width: 100% }`), select text no longer clipped, wrapping headers, thread header, phone day view, phone appointment list |
| #208 | `apps/e2e`: Playwright end-to-end suite + CI job `e2e` (see `apps/e2e/README.md`) |

## The e2e suite (`apps/e2e`)
- Production build of `apps/web` + fresh DB `asr_e2e` + fake Supabase Auth (`servers/fake-auth.ts`) +
  mocks for Razorpay / SES / STS / SNS / Resend (`servers/mocks.ts`); `servers/fetch-preload.mjs` routes
  outside calls to the mocks and blocks everything else.
- Run locally:
  `bash scripts/test-db.sh start && export TEST_DATABASE_URL=postgres://postgres@localhost:54329/postgres`,
  then `pnpm --filter @asr/e2e e2e:build` (again after app changes) and `pnpm --filter @asr/e2e e2e`.
  Chromium: `PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers` in the cloud container.
- Specs 01–05 are the money flows, 06 checks phone width on pages using 02–05's data.
- Helpers (`tests/helpers.ts`): `newWorkspace`, `db` (read-only checks), `tick()` (jobs tick),
  `sentTo("ses" | "razorpay" | "resend")`, `mock()` (e.g. `/__mock/sns-sign`), `eventually()`.
- Tips: a long-running server on :3100 is reused locally (`reuseExistingServer`); restarting resets the DB.
  Don't run `prettier --write` on app files (the repo isn't formatted with it; it reflows whole files).
  Run `pnpm --filter @asr/web exec vitest run` when touching components (web tests mock `next/navigation`).

## Next steps (current task)
Hunt bugs with the e2e suite across the main flows and fix what fails, **one PR per area, each fix with a
test** (unit/RLS test in `packages/*/test` and/or a new e2e spec):
1. Sign-up / onboarding (invites, team member joins, client onboarding)
2. Contacts (create / edit / import CSV / tags / smart lists / notes / tasks)
3. Conversations UI (excluding WhatsApp code): notes, send later, snippets, assign, star/unread, close
4. Calendar booking (paid bookings via Razorpay, round robin, booking manage link: reschedule / cancel)
5. Opportunities (create deal, move stage, won/lost, pipeline edit)
6. Funnels / forms (form builder → public form, multi-step, disqualify, webinar/booking templates)
7. Payments (coupons, order bump, subscriptions, refunds, invoices list)

Known non-bugs: `9876543210` is rejected as a junk number by lead validation (the placeholder shows it as an
example). A 30-minute block on the calendar grid only shows the name (details in its title / panel).

## Status log
- 2026-12-05: handoff written; bug hunt across the seven areas (branches `claude/e2e-<area>-<ts>`), specs 07–13.

| PR | Area | Found / fixed | Spec |
|---|---|---|---|
| #213 | Contacts, opportunities | `+91 98100 22222` was stored with spaces (two formats in one account; digit search and exact-match checks missed it) → `+` numbers lose only formatting; "Fix numbers" cleans old ones | 07, 08 |
| #215 | Conversations UI | Search missed full names, phones typed with spaces and older messages | 09 |
| #216 | Calendar booking | A booking's raw phone overwrote the contact's tidy number (also checkout, webinar, chat) → `storedPhone()` | 10 |
| #217 | Funnels / forms | Long menus ran off the screen: the form builder's "New step" couldn't be reached on a laptop → menus scroll | 11 |
| #218 | Payments, onboarding | No bugs (bump, coupon, partial refund; team invite with Contacts only) | 12, 13 |
| #219 | Calendar booking (paid) | "You're booked!" could show before the visitor paid (a checkout URL that isn't http(s)) → error instead | 14 |
| #220 | Opportunities | A second stage with the same name (e.g. another "Negotiation") was accepted → refused, ignoring case | 17 |
| #222 | Contacts (smart lists) | Tag filters / smart lists / bulk tag add-remove matched case exactly, unlike automations and broadcasts → ignore case | 18 |
| #223 | Payments (subscriptions, free trials) | No bugs (first charge via Checkout's signed callback, renewal webhook delivered twice → recorded once, cancel at period end; 7-day trial → charge at the end, one trial per buyer). Mock now has Razorpay plans / subscriptions and a Checkout stand-in | 19, 20 |
| #224 | Onboarding (client plans) | Archived client accounts still counted toward the plan's account limit when onboarding (not in Plan & usage) → migration **0300**; the full "sell a client plan" flow works | 21 |
| #221 | Webinars, calendar booking | No bugs (registration tags the contact, registering again doesn't duplicate; round robin gives the same time to the free person, refuses a third) | 15, 16 |

Not bugs (checked): tags keep their case everywhere; forms/bookings match contacts by a digits-only phone key
(`app.phone_key`), so no duplicates; a module someone can't open is a 404; contact delete is a hard delete.

**Merged 2026-12-05:** #212, #213, #215–#219 (batch; the Vercel status on PRs fails only because of the
deploy cap, CI `check` + `e2e` were green).

**Merged 2026-12-05 (second batch):** #220, #222, #223. **Next:** merge #224 and this PR (#221).

**Migrations:** 0300 is used (#224). Prod (`uizmnieoaojzckutudtt`) was at 0275 on 5 Dec (0276–0278 from the other
session not applied yet): apply 0300 **after** 0278. Drizzle's migrator skips a migration whose journal `when` is
older than the last applied one, so the other session's migrations must also be applied (or merged) before 0300.
0300 has no `meta/_snapshot.json` on purpose (schema unchanged; avoids a second snapshot with the same `prevId`).
Open question for Arhaan: the agency's own (internal) workspace counts toward the plan's client-account limit
(usage page and onboarding), so a Free agency can't sell a client plan (its one place is the workspace).
The handoff's earlier hunting ideas are covered now: archiving / restoring accounts (36), instalments (38), a client account sold on a subscription (39).
Tip: dnd-kit's keyboard reordering in specs needs a short pause between key presses (see spec 17).

## QA list from Arhaan's manual E2E run on prod (16 items), 2026-12-05
| PR | Items | Fix | Spec |
|---|---|---|---|
| #225 | 1, 2, 3, 16 | Duplicate-phone warning, E.164 storage on edit; contacts search as you type; History shows notes and tasks; template placeholder custom-field groups hidden | 22 |
| #226 | 4, 11 | Times in the account's time zone everywhere (`lib/zone-time.ts`, the server runs in UTC); workflow log with seconds, finished waits read "waited" | 23 |
| #227 | 5, 7 | Add deal shows instantly (optimistic card); board no longer clipped (`data-wide` lifts the page width cap); dnd live region gives deal/stage names | 24 |
| #228 | 10, 15 | "Send Meta event" with no dataset warns on its card and on save; `ActionForm` locks on submit (no double Create) | 25 |
| #229 | 6, 8, 9 | /meta-ads streams the dashboard (Suspense; Meta calls outside the DB transaction); no "₹0.01" axis label on empty charts; WhatsApp 24-hour window re-checked every minute and template mode follows it | unit |
| #231 | 12, 13, 14 | Full name form field; web address at page creation; draft Preview (`/preview/<account>/<page>`); custom code sections get the page's font and padding | 26 |
| #232 | (e2e) | Booking specs waited for hydration (slot labels flip from the calendar's zone to the visitor's) | 03, 10, 14, 16 |

Notes from the list:
- Item 9: prod data was right (one WhatsApp conversation, last inbound 11:04Z); the exact label couldn't be reproduced, the stale state was fixed.
- Item 13: same account, so first touch is by design. **Follow-up (needs a design choice):** the `_asr_t` first-touch cookie is set on the app host with path `/`, so on the shared app domain one visitor's first touch is shared across *all* accounts' `/p/...` pages; the proxy doesn't know the account from the path before the page loads.
- Item 6: not covered by e2e (no Meta Graph mock; `GRAPH_URL` is hard-coded). **Follow-up:** a Graph mock in `servers/mocks.ts` would let specs cover Meta Ads, datasets and social.

## QA pass on features without e2e specs, 2026-12-05
| PR | Area | Found / fixed | Spec |
|---|---|---|---|
| #233 | Courses, memberships, community | "1 lessons", "1 comments" and the like → `lib/plural.ts`; `studentSignIn` helper (the emailed portal link) | 27, 28 |
| #234 | Calendars (staff) | No bugs (list search, reschedule, completed, CSV, week view, day off, pause) | 29 |
| #235 | Conversations (website chat), documents | The chat frame crashed after the first message in newer Chromium (`scrollIntoView()` returns a Promise; an arrow-bodied effect returned it as the cleanup) → block body; labelled chat inputs and the copy-link box | 30, 31 |
| #236 | Reputation | The rating page kept showing the stars after a rating was saved (redirect to the same URL without `revalidatePath`) | 32 |
| #237 | Social planner | An agency's approval read "Published by the agency without approval" before anything went out → "Approved by the agency (override)". **Graph mock** in `servers/mocks.ts` (Login's token swaps, one Page, webhooks, feed/photos/comments), so specs can now cover Meta too | 33 |
| #238 | GHL parity: calendars | Staff book appointments for contacts (Calendars page and the contact's page), docs/CALENDARS.md "Booking for a contact"; GHL-PARITY.md gets a Calendars section | 34 |

Tips: a redirect hop can't be caught with `page.route` (Chromium follows it), so the Facebook Login spec takes
the app's start route in hand (`route.fetch({ maxRedirects: 0 })`). Meta Ads and datasets have their own
`GRAPH_URL` in `packages/core/src/meta-ads.ts`; the mock answers unknown Graph GETs with `{ data: [] }`.
| #240 | GHL parity: calendars | Collective calendars (docs/CALENDARS.md "Collective calendars"): a time is open only when every member is free; a booking blocks each member on their other team calendars; checked again in the database under the members' locks. Migration **0301** (hand-written, no snapshot) | 35 |

**Migration 0301** (`0301_collective_calendars.sql`): **applied on prod 5 Dec 2026** (after 0279 and 0300); all 8
functions, their grants and `calendars_kind_check` match the repo (md5 of `pg_get_functiondef`).
It replaces `get_public_calendar`, `calendar_team_busy`, `pick_calendar_member`, `reschedule_appointment_public` and
`calendar_host_connections` with versions that know `collective`, and adds `host_busy`, `collective_busy` and
`book_collective_appointment` (granted to `anon`, like `book_team_appointment`).

| PR | Area | Found / fixed | Spec |
|---|---|---|---|
| #241 | Accounts, Meta datasets, instalments | No `not-found.tsx` anywhere: every `notFound()` (a deleted client account, a wrong link, a booking link of a deleted account) showed Next's bare unbranded 404 with no way back → `app/not-found.tsx` (neutral wording, visitors see it too). The dataset's edit and remove buttons were icon-only with no accessible name → `FormDialog` `triggerLabel`. Graph mock answers Conversions API events (JSON body; `e2e-bad-token-…` is refused like an expired token). Instalments and client accounts sold on a subscription (failed payment → grace warning → cleared; cancelled → paused; subscribing again relinks the same account): no bugs | 36–39 |
| #244 | Broadcasts, projects, companies, custom objects, trigger links, A/B tests | The page editor never showed "Live" for a published page: it compared the parsed content (keys in schema order) with the raw jsonb live copy (keys in Postgres order) as JSON strings → `getPage` returns `liveInSync` from jsonb equality. A company with only billing details showed them and "No details yet." together → fixed. "Add from contacts" named a company after a random spelling when rows came in together (an import) → prefers mixed capitals ("Smile Dental" over "smile dental"). The workflow trigger's Link / Pipeline / Stage / Course dropdowns had no accessible name → labelled. Broadcasts (tags, except, Do not disturb, custom values, unsubscribe), projects, duplicate merge and custom objects: no bugs | 40–44 |
| #245 | Templates, custom roles | Deleting a template took one click with no question, even when plans load it → asks first and says what happens (plans start blank; accounts made from it keep their setup). The client-account limit said "Your agency plan allows 1 client accounts" → singular (`guarded`). Templates (a value, a published page and an active automation arrive as drafts in the new account) and a client account's own role with "assigned records" (an invite with it sees only the contacts they own; deleting the role moves them to another): no other bugs | 45–46 |
| #246 | Webinar Q&A, support access, log in as | The agency's Support access list showed no name for the support person: profile RLS hides platform staff from the agency → `listSupportGrants` fills names from `app.list_platform_staff` ("A former ASR team member" if they've left). A Watch now viewer's question answered from the Questions tab reaches the room; a one-account grant opens that account but not the agency's settings, and revoking ends it at once; "Log in as" (super-admin key switched on) shows only the teammate's modules and logs changes as "Owner (logged in as …)": no other bugs | 47–49 |
| #248 | Team board, team chat | Team chat's quick notes lost what you'd typed if you clicked another note (or the Chat tab, or another client) within a second: switching reset the editor before the autosave ran → saves first, and on leaving; the note list now shows new titles after a save; deleting a note (often logins) asked nothing → asks first; the unread count beside a client stayed after you'd read it → clears. On the board: a task could only change column by dragging (no keyboard sensor) → Status in the task dialog; deleting a task asked nothing → asks first; "overdue" used the UTC date, so in India a task due yesterday wasn't flagged until 5:30 am → the viewer's own date; "Added to their's board" when the name was missing → "Added to their board." | 50–51 |
| #249 | Leaderboard, members' own posts, client onboarding | A member's "Delete my post" deleted it but the group feed it landed on still showed it: `deleteOwnAction` redirected before `revalidatePath` (redirect throws) → revalidates first; deleting your own post (and its comments) or comment took one click → asks first. Points (post 2, comment 1, a like from someone else 1, your own like 0), ranks, levels and periods are right, and deleting a post takes its points back. The client's own project page (Client onboarding only): steps tick off and undo, the team sees it, the team's own tasks and project board stay hidden: no bugs | 52–53 |
| #251 | Custom values, the client's project page | Renaming a custom value to another value's name was allowed (adding one wasn't), leaving two alike entries in the merge tag picker → the same check on save; a one-phase project (no road to launch) told the client "Thank you for working with us." at 0% → "Our team is working on it…" until it's done. Not covered this pass: Meta Ads (needs an agency Meta token and Graph mocks for insights and campaigns), the media library (no Storage fake) | 53 |
| #252 | Activity log, agency roles | "Older activity" (agency and client account) skipped entries: it asked for rows older than the last one's time, but one transaction logs many rows at the same moment and a JavaScript date drops Postgres's microseconds, so the rest of that moment was never shown (a new agency: 56 entries, only 50 reachable) → pages by the last entry's id on (created_at, id) at full precision, ties ordered by id; old date links still work. Filters by account and change work. Agency roles: a client role with its own permissions, pushed to every client account and to ones made later, renamed and deleted (the accounts keep their copies): no bugs | 54–55 |
| #253 | Archived client accounts in agency lists | An archived client account (in the trash for 30 days) still showed in agency Reports (its numbers in the totals), SaaS income (client count, by plan, the paused list linking to a 404), the agency's Projects, "Project tasks assigned to you" on the board, and Team chat's client list: RLS doesn't hide them (agency members may restore them) → those queries skip `deleted_at` rows like `listSubAccounts` does. Built-in email usage still lists them (the month's sends happened) | – |
| #254 | Agency reports, SaaS income, plan usage | Covers what #253 fixed: two client accounts side by side, totals, sorting, presets, custom ranges, old `?days=` links, the SaaS income CSV, and a deleted account dropping out of reports, SaaS income and plan usage. Fails on main before #253 | 56 |
| #255 | Agency AI settings | A monthly AI cap on a client account that had no AI use yet that month saved, but the settings page showed it empty again (it read caps from the month's spend rows only) → reads them from the budgets (`listBudgets`). Removing a provider key (which stops every client's AI that uses it) took one click → asks first. The Save buttons for models, caps and prices were icons with no name for screen readers, and the price boxes were labelled "input", "cacheRead"… → named ("Save price for claude-sonnet-5-5", "claude-sonnet-5-5: input per M tokens"). A blank model, a negative cap or a batch multiplier above 1 showed Zod's generic text → plain messages. AI spend page loads | 57 |
| #257 | Agency email sending, agency settings | Removing a sending domain (the agency's, which every client account may be using, or a client's own), a client's website domain, or the agency's custom app domain (where its team and clients sign in) took one click → asks first, saying what stops (`SubmitButton` takes a `confirm` message). Covered with no other bugs: adding, verifying, using and no longer using an agency sending domain (bad and repeated domains refused); agency name and colour (too-light colours refused), client onboarding details, logo file checks, the mailbox checker (can't switch on without a key; the key is stored encrypted and kept when switched off), and connecting the app domain. Not covered: logo upload itself (no Storage fake) | 58–59 |
| #258 | Client plans and features | Deleting a client plan took one click → asks first. A client's "Request upgrade" showed on the agency dashboard saying "change it in Plans & features" with no way there → a link; requests from a client account in the trash stayed on the dashboard → left out. Someone invited with no modules yet saw an empty "CRM" heading in the sidebar → left out until there is something under it. Covered with no other bugs: a plan hiding a feature (gone from the menu, its page 404s) and locking another (listed as locked, an upgrade page, one request remembered), a single account switched on above its plan, and a plan in use that can't be deleted until the account is moved off. Agency team: inviting an admin, limiting them to chosen client accounts, making them an owner, keeping at least one owner, removing them: no bugs | 60–61 |
| #259 | Project Studio reviews | A general comment (nothing selected in the text or image), from a guest on a no-login link or from the team in the app, always failed with "Write a comment.": "no anchor" was sent as JSON `null`, which the anchor check refuses (only SQL NULL passes) → sends SQL NULL. Once a new version was sent, the previous version's guest links vanished from the item page, though they keep working until they expire, so they couldn't be turned off → every version's links are listed, older ones marked "earlier version". Review status showed raw values ("in_review", "changes requested") → "In review", "Changes requested", "Replaced by a newer version". The review email didn't say what was being reviewed → names the item in the text and subject. Covered with no other bugs: password links (wrong password, name required), request changes with a note, a new version, in-app approval, the old link saying what happened, turning links off. Not covered: the AI generators (no AI provider mock) | 62 |
| #260 | Client account settings, Connect an AI app | GSTIN boxes stopped typing at 15 characters, so a GSTIN pasted with spaces (the server strips them) was cut short and refused → 20 (all six GSTIN boxes). Connected AI apps showed when an app was connected in UTC (the server's zone) → India time; its Disconnect buttons now say which app. Covered with no other bugs: account name and time zone (unknown zones refused), GST details (bad check digit, missing legal name and address, HSN/SAC, rate, prefix and next invoice number, clearing the GSTIN), and the MCP connector's OAuth in a browser: registration (non-https refused), a request with another return address refused, signed out → sign in → back on the consent screen, Deny and Allow returning to the app with its state, PKCE code once only, the MCP endpoint without and with the token, Disconnect stopping the access and refresh tokens | 63–64 |
| #262 | Dates in India time | About 20 date formatters ran on the server with no time zone, so they used the server's UTC: between midnight and 5:30 am India time they showed yesterday's date, and times of day (community posts, team chat, support) were 5½ hours behind. Client components rendered UTC on the server and the browser's zone after, so the two didn't match → all use India time (`DEFAULT_TIME_ZONE`), like the agency pages already did. Formatters with no locale (the social planner calendar, a webinar's times for the visitor) still show the visitor's own time, on purpose | – |
| #264 | Custom fields, contacts export | The contacts CSV's "Added" column and file name used the UTC date (the server's zone), so a contact added after midnight India time showed the day before → the account's time zone (the appointments export's file name too; an import's default tag uses the person's own date). The reorder arrows were all named "Move up" / "Move down" → "Move Budget up". Covered with no other bugs: adding money, dropdown, date and yes/no fields, reordering, renaming, a group and moving a field into it, filling every field on a new contact, the export's columns and values, deleting a field | 66 |
| #263 | Platform owner's admin pages | An owner visit lasts 4 hours, but the list of open visits showed only the date it ends ("until 5 Dec 2026") → the date and time in India time. Covered with no other bugs: creating an agency with its owner's invitation (emailed, and the link shown), changing its plan and name, opening another business's agency (a logged visit, "Open" hidden while it lasts) and ending it, opening one client account from the agency's page, delete with the typed name (a wrong name refused) and restore, ASR's GST details, Platform revenue | 65 |
| #265 | Media library, agency logo; a Storage fake for e2e | The e2e fake Supabase server now also stands in for Storage (`/storage/v1`: upload, public and signed reads, signed uploads, remove; in memory, no access rules, since storage RLS is tested in packages/db), so file uploads can be covered. The media library's Copy link and Archive buttons didn't say which image they act on → "Archive Diwali banner". Covered with no other bugs: non-images and broken images refused with a reason, an upload stored and shown with its size, rename, tags, folder, archive and bring back, and the agency logo (a bad file refused, upload, shown, removed) | 67 |
| #PRMEDIA | Media library, agency logo; a Storage fake for e2e | The e2e fake Supabase server now also stands in for Storage (`/storage/v1`: upload, public and signed reads, signed uploads, remove; in memory, no access rules, since storage RLS is tested in packages/db), so file uploads can be covered. The media library's Copy link and Archive buttons didn't say which image they act on → "Archive Diwali banner". Covered with no other bugs: non-images and broken images refused with a reason, an upload stored and shown with its size, rename, tags, folder, archive and bring back, and the agency logo (a bad file refused, upload, shown, removed) | 67 |
| #PRTWOSTEP | Two-step sign-in, forgot password; MFA and recovery links in the e2e fake | The e2e fake Supabase server now does TOTP authenticators (enroll, challenge, verify with real RFC 6238 codes, unenroll; `aal2` sessions; factors in `auth.mfa_factors`; `totpCode(secret)` for tests) and "Forgot password?" (PKCE recovery links, read with `GET /auth/v1/__last_link?email=`; a password change needs `aal2` with an authenticator, and the same password is refused, as in Supabase). Bugs: the proxy remembered "no authenticator" per person for 30 seconds, so a sign-in right after turning it on could skip the code → remembered per session. Password sign-in landed on the code page with the address bar still showing the page asked for (an action's redirect, then the proxy's) → straight to `/auth/mfa?next=…`. Covered with no other bugs: a cancelled set-up then starting again, a wrong first code, turning it on, a second device with the same name refused, the code asked before any page (and `/account/security`), a wrong code, signing out from the code page, removing the only authenticator, the next sign-in going straight in. Forgot password, no bugs: the same answer for an unknown email, the link opening "Set your password", mismatched and reused passwords refused, the link working once, the old password refused and the new one working, the signed-out page and a refused link's reason, and with two-step sign-in on the code page first, then back to save | 68, 69 |
