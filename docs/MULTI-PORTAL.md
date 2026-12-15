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
| Who is a member | |
| Roles | |
| Leaderboard and points | |
| Member chat | |
| Onboarding (welcome, guidelines, checklist) and the bell's "seen" marker | |
| Removing or blocking a member | |
| Visits and About page numbers | |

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
- **People who aren't members:** someone who asks to sign in to a portal they aren't a member of gets an email
  saying so, with that portal's About page and offers (courses they can buy). The screen in the browser is the same
  as for members, so nobody learns who is a member. Google sign-in, where we know who it is, shows a friendly "No
  access to VIP" page with the same offers.

Sends say where they are from and link to the right portal: sign-in links, reply and chat notices, event reminders,
module unlock emails and announcements. `app.portal_address_of(portal)` resolves the address.

## In the CRM

Courses & Community gets a **Communities** list:

- create, rename, archive and restore portals;
- a switcher in the area's header to pick the one being worked on (remembered per account in a cookie).

Branding, Domain, Settings, the About page and Onboarding are the selected portal's. The Courses, Community and
Members lists show the selected portal's own. New courses and groups go into it. A course can be moved to another
portal, and its group moves with it.

**Portal domains** use the existing Vercel flow (`addDomainToVercel`, `checkDomainOnVercel`), one per portal, for
example `members.asrmediapro.com` for one and `vip.asrmediapro.com` for another.

## MCP

- **New tools:**
  - `list_member_portals`;
  - `create_member_portal`;
  - `update_member_portal` (rename, archive, restore);
  - `move_course_to_portal`.
- **Existing tools that gain an optional `portal_id`** (defaulting to the first portal):
  - `set_portal_branding`, `get_portal_branding`, `set_portal_address`;
  - `add_domain` (purpose `portal`);
  - `create_course`, `create_community`;
  - `list_courses`, `list_communities`;
  - `list_portal_members`, `send_portal_link`, `list_portal_links`.

## Pull requests

1. **Foundation** (migrations 1413/1414): `portals`, `portal_id` columns, backfill, triggers and RLS. No behaviour
   changes.
2. **Portal-scoped member portal:**
   - routes, tokens, cookies and the no-access page;
   - every `student_*` / `portal_*` / `community_*` function scoped to the portal;
   - sends.
3. **CRM:** Communities list, switcher, per-portal settings, branding and domain, lists filtered by portal, moving a
   course.
4. **MCP tools.**
