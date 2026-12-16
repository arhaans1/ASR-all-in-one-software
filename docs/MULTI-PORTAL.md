# Several member portals per client account

A client account can have several member portals, for example *India* and *US*, or *VIP* and *General*. The app calls
them **communities**: the Communities list in Courses & Community. Each portal is fully separate:

- its own name, look (everything in `portal_settings`), address (`/learn/<slug>`) and custom domain;
- its own main community and groups, with their feeds, events, invites and join requests;
- its own courses;
- its own members, roles, leaderboard and member chat.

The same person (one contact in the account) can belong to several portals. Signing in to one portal shows only that
portal.

In code and SQL the entity is a **portal** (`portals`), because `communities` already names the spaces inside one:

- **main community:** the portal's single row with `kind = 'general'`, shown on its Community tab;
- **groups:** its rows with `kind = 'group'`.

## Data

`portals` has `id`, `agency_id`, `sub_account_id`, `name` (the team's name for it), `status` (`active` / `archived`),
`position` and `created_by`.

**Each account's first portal has the account's own id.** Migration 1413 adds one for every account, and the
`add_first_portal` trigger adds one for each new account. That is what keeps everything that already exists working:

- `/learn/<account id>` is the first portal's address;
- a signed student token (`<contact>.<id>.<exp>.<sig>`) for the account is a token for its first portal;
- the theme cookie `asr_pt_<id>`, cookie paths and links in emails already sent keep working.

These tables have a `portal_id`:

| Table | Rule |
|---|---|
| `portal_settings` | One row per portal. |
| `communities` | One main community per portal. A course's group is always in its course's portal. |
| `courses` | The portal the course belongs to. |
| `domains` | Portal domains only: one per portal. Site domains have none. |

The `portal_default` trigger fills `portal_id` with the account's first portal when an insert leaves it out. Code
written before portals therefore keeps putting things in the first portal. Composite foreign keys
`(portal_id, sub_account_id)` keep a row in a portal of its own account. Deleting a portal deletes what is in it; the
app only archives.

### Per portal or shared

| Per portal | Shared across the account |
|---|---|
| Look, address, domain | The contact (one person) |
| Main community, groups, feed, events, invites, join requests | The member profile: name, photo, bio, links |
| Courses, and access to them | Orders, subscriptions and invoices |
| Who is a member | Member chat (for now) |
| Roles | Onboarding progress and the bell's "seen" marker (for now) |
| Leaderboard and points | Removing or blocking a member (for now) |
| | Visits and About page numbers (for now) |

"For now" items are kept per account in this first version and listed under *Later* below.

## Who is a member

A contact is a member of a portal when they have any of:

- an active enrollment in one of its published courses;
- an active membership in one of its published communities (the main community or a group);
- team access (`source = 'team'`) to it.

This replaces `app.student_has_access(account, contact)`, which counted any access anywhere in the account.

Access from purchases is unchanged, and follows the course or community a product gives:
- **Buying a course:** enrolls the contact in the course (`grant_course`). That makes them a member of the course's
  portal and gives the course's group (`sync_course_group_member`).
- **Other groups:**
  - paid groups stay locked, with their Pay button (`access_offers`);
  - `included` courses in a group follow the group (`community_course_access`).
- **Cancelling, pausing or a failed renewal:** takes access away as before (`set_subscription_state`,
  `subscription_access_on_status`), and with it the membership of that portal if nothing else gives it.

## Addresses and sign-in

A portal is reached at:

- `/learn/<portal id>`;
- `/learn/<slug>` (`portal_settings.slug`, unique across all accounts);
- the root of its portal domain.

`app.portal_route` and `app.resolve_domain` return the portal as well as the account. The app's portal routes take the
portal id; for the first portal that id is the account's, so nothing moves.

Sign-in is scoped to one portal:

- **Tokens:** a signed student token names the portal: `<contact>.<portal>.<exp>.<sig>`. `verifyStudentToken(token,
  portal)` refuses a token for another portal.
- **Cookies:** the session cookie `asr_learn` is set on the portal's own path or domain, so two portals in one
  browser each have their own.
- **Email links:** the sign-in email's link goes to the portal it was asked from.
- **People who aren't members:** a contact who asks to sign in to a portal they aren't a member of gets an email
  saying "You don't have access to <portal> yet", with a link to the portal (`app.portal_no_access`, `sendNoAccess`).
  The screen in the browser is the same as for members, so nobody learns who is a member. A course or group of
  another portal is not found (404) in this one.

**How the app knows the portal.** The proxy (`apps/web/src/proxy.ts`) works out the portal from the address (`/learn/<id
or slug>` or the portal domain), rewrites other portals' addresses to the account's routes, and sets the trusted header
`x-asr-portal-id` (`PORTAL_ID_HEADER`); it strips any portal headers the browser sent. The portal's server code reads
it with `portalIdOf()` / `requestPortal()` and starts every portal transaction with `setPortalScope(tx, portalId)`,
which sets the transaction setting `app.portal_id`. The SQL functions read it with `app.current_portal()`:

- `app.in_portal(p)` is true when no portal is set (team pages and background jobs see the whole account) or `p` is it;
- `app.portal_or_first(account)` is the set portal or the account's first one;
- `app.portal_has_access(account, contact, portal)` is the membership rule above; `student_has_access` and
  `has_member_access` keep their names and check the set portal.

Server code without a request (reminders, notices, unlock emails) finds the portal of a community, course or event with
`app.portal_of(kind, id)` and links with `app.portal_address_of(portal)`.

Sends say where they are from and link to the right portal: sign-in links, reply and chat notices, event reminders,
module unlock emails and announcements. `app.portal_address_of(portal)` resolves the address.

### Later

Not portal-scoped in this version (kept per account):

- member chat (`member_chats` has no portal);
- onboarding progress and the bell's "seen" marker (per contact on `member_profiles`);
- removing and blocking a member (`contacts.portal_blocked_at`);
- portal visits and the About page numbers;
- the team's Analytics tab;
- signed-out invite links (`portal_invite_join`): they join the invite's own community, but the visitor's sign-in link
  goes to the first portal.

## In the CRM

Courses & Community has a **Communities** tab (`learning/communities`):

- account admins add, rename, archive and restore portals (`createMemberPortal`, `renameMemberPortal`,
  `setMemberPortalStatus`; RLS `portals_write`). The first portal can't be archived (the `portal_guard` trigger, 1419;
  the Communities tab says so where Archive would be). A new portal's main community is made with it and takes its name
  (`ensureGeneralCommunity`; the first portal's stays "Community");
- anyone in the area picks the portal they work on ("Work on this", or the **Community** picker in the area's header
  when there is more than one active portal). The pick is the `asr_cc_portal` cookie on `/s/<account>`
  (`apps/web/src/lib/learning-portal.ts`); `requireLearning` returns it as `ctx.portal` (an active portal, else the
  first).

The tabs are the picked portal's. Their reads run in `asPortalUser(portalId, fn)`: as the person (RLS), with
`setPortalScope`, so the lists that filter with `app.in_portal(portal_id)` show that portal only: `listCourses`,
`listCommunities`, `recentCommunityActivity`, `learningOverview`, `portalShareLinks`, `listPortalMembers` (and
`app.portal_people` for the counts). Without a portal set (other team pages, MCP, jobs) they list the whole account as
before.

- **Overview, Courses, Community, Members & access:** the picked portal's numbers, link, share links, courses, groups
  and members; "Send sign-in link" and "Add people" send links for it.
- **New courses and groups** go into it (`createCourse` / `createCommunity` with `scope.portalId`); a duplicated course
  stays in its original's portal; a course's group follows its course.
- **Branding, Domain, Settings:** its `portal_settings` row, address name, portal domain, main community, member chat
  and post approval. A course's or group's own page (About page, onboarding, invite links, preview, student portal
  link) uses that course's or group's portal.
- **Open member portal** and **View as** open the picked portal (`/s/<account>/open-portal?portal=<id>`).
- **Moving a course** (course → Settings → Community, `moveCourseToPortal`): the course and its group move; its
  students become members of the new portal. Included-course links between a group and a course in different portals,
  and bundle items across portals, are removed. The area switches to the new portal.

**Portal domains** use the existing Vercel flow (`addDomainToVercel`, `checkDomainOnVercel`), one per portal, for
example `members.asrmediapro.com` for one and `vip.asrmediapro.com` for another.

Archiving or restoring purges the proxy's cached answers for the portal's id, address name and domain. "Open member
portal" for an archived community (`/s/<account>/open-portal?portal=<id>`) goes to the Communities tab with
`?archived=<id>`, which says "This community is archived" (Restore it below for account admins, and a link to open
the first community); a community that doesn't exist is still "not found".

The **Analytics** tab still covers the whole account.

## MCP

`apps/web/src/lib/mcp/tools-portals.ts`:

- **New tools:**
  - `list_member_portals`;
  - `create_member_portal` (idempotent by name);
  - `update_member_portal` (rename, archive, restore; purges the cached addresses like the app);
  - `move_course_to_portal`.
- **`portalArg` / `usePortal(tx, sub, portalId)`**: an optional `portal_id`, checked against the account's portals
  (RLS) and set as the transaction's portal scope, so `app.in_portal` lists and the `portal_or_first` SQL functions
  answer for it. Left out: the first portal for single-portal tools, the whole account for lists.
- **Existing tools that take `portal_id`:**
  - `get_portal_branding`, `set_portal_branding`, `set_portal_address`, `list_portal_links`;
  - `list_portal_members`, `get_portal_member`;
  - `add_domain` (purpose `portal`; the domain's `portalId` is in the output);
  - `create_course`, `create_community` (where the new one goes);
  - `list_courses`, `list_communities` (filter; each row has its `portalId` and its own portal links).
- **Follow the item's portal without a `portal_id`:** `send_portal_link`, `enroll_student`, `add_community_member`
  and the invite-link tools use the course's or group's own portal for links and sign-in.

## Pull requests

1. **Foundation** (migrations 1413/1414): `portals`, `portal_id` columns, backfill, triggers and RLS. No behaviour
   changes.
2. **Portal-scoped member portal:**
   - routes, tokens, cookies and the no-access page;
   - every `student_*` / `portal_*` / `community_*` function scoped to the portal;
   - sends.
3. **CRM and MCP** (migration 1419, `portal_guard`): Communities list, switcher, per-portal settings, branding and
   domain, lists filtered by portal, moving a course, and the MCP tools above (one PR: the MCP coverage test wants
   the new actions' functions in tools).
