# Hierarchy, roles and permissions

**Platform (ASR) › Agency › Sub-account › staff with roles › end customers.** ASR Media Pro is agency #1;
the model is built for many agencies.

| Level | What it is |
|---|---|
| Platform | ASR: plans, entitlements, support grants, audit. Platform staff are rows in `platform_admins` (`role`: owner, admin, support); owners are the super admins, managed on `/admin/super-admins` (`app.platform_add_super_admin` and friends, migration 1416; invitations in `platform_admin_invites` for people without an account). The `platform_admins_keep_owner` trigger keeps at least one. The retired test account `superadmin@example.com` is blocked from signing up or being added (migration 0436). |
| Agency | A tenant: its staff, client accounts, templates, client plans, white-label, AI settings. |
| Sub-account | `kind = 'client'` (a client business: CRM, funnels, automations, Project Studio) or `kind = 'internal'` (the agency's own workspace). `status`: active or suspended. |
| End customers | Contacts, students and community members. `profiles.kind = 'customer'`, portal access only, **never a staff membership**, so every staff policy fails closed for them. |

## Building in phases

| Phase | What | State |
|---|---|---|
| 1 | Catalog, system roles, memberships (backfilled), `app.can` / `app.in_scope`, this doc | Done |
| 2 | Permission settings UI, agency custom roles, assigned client accounts, data scope enforced on contacts, notes, deals, conversations, messages, appointments; memberships become the source of access | Done |
| 3 | Plans and feature gating (enabled / locked / hidden) joins the ceiling | Done |
| 4 | Onboarding: manual, from a template, after checkout | Done |
| 5 | Log in as (impersonation), platform support grants, audit with the real actor | Done |
| 6 | Project Studio scoping and review rails (guest review links) | Done |

## The catalog (`packages/core/src/permissions-catalog.ts`)

One TS const is the source for the database seed and the UI. `permissions(key, module, level,
label, is_sensitive, superadmin_only)` is seeded from it.
`pnpm --filter @asr/core exec tsx scripts/permissions-seed.ts` prints the SQL for a migration, and a
test checks that the database matches.

- Keys are `<module>.<action>`. **`<module>.view` is the module's toggle**: every other key of the
  module also needs it.
- Sub-account modules use the names the existing policies already use (`modules.ts`), plus
  `dashboard`, `media`, `settings`, `users` and `project_studio`. The brief's names map to them as
  follows:
  - sites and forms → `funnels`
  - workflows → `automations`
  - marketing (broadcasts) → `conversations`
  - memberships → `courses`
  - communities → `community`
- Agency keys: `sub_accounts.*`, `team.manage`, `snapshots.manage`, `saas_plans.manage`,
  `white_label.manage`, `billing.manage`, `ai_settings.manage`, `api.write_tokens`, `tenant.*`.
- Platform keys: `platform.agencies`, `platform.plans`, `platform.superadmin_keys`, `platform.support`.
- **Sensitive keys** (delete, export, refund, billing, integrations, team management…) are off for
  members and staff unless granted.

### Super-admin-only keys

Only the **platform owner** can switch these on for an agency (`agency_superadmin_keys`). Until then
`app.can` returns false for everyone in that agency, whatever their role or overrides. Once on:

- agency owner and admin roles carry them;
- client roles never include them by default; they are given one person at a time.

| Key | What |
|---|---|
| `project_studio.generate` | Clients generate with AI |
| `project_studio.edit_copy` | Clients edit copy in review |
| `users.impersonate` | Log in as a team member |
| `funnels.domains` | Custom domains |
| `conversations.whatsapp_qr` | Unofficial WhatsApp (QR) |
| `api.write_tokens` | Agency MCP/API write tokens |
| `sub_accounts.transfer` | Cross-agency transfer |
| `tenant.export`, `tenant.hard_delete` | Export or permanently delete tenant data |

`funnels.custom_code` ("Custom code on pages (head/body scripts)") was one of these until migration 1500. It's now on in
every agency and client role but Client reviewer (it does nothing without the Pages module), and any role or person can
have it turned off. Still marked sensitive, so giving someone a module doesn't add it by itself; their role does.

## System roles (seeded; not deletable; agencies can change them for themselves or clone them into custom roles)

| Role | Level | Grants |
|---|---|---|
| Platform owner | platform | All platform keys (Arhaan) |
| Platform admin | platform | Agencies and plans; **no tenant data without a grant** |
| Platform support | platform | Tenant access only while a grant is active (phase 5) |
| Agency owner | agency | Everything in the agency and its client accounts (billing, white-label, transfer) |
| Agency admin | agency | All client accounts, users, templates and plans; not billing, white-label, transfer or tenant export/delete |
| Agency manager | agency | Admin in the client accounts they're assigned to; impersonation only if granted |
| Agency staff | agency | Assigned client accounts, non-sensitive module rights and custom code on pages |
| Account owner | sub-account | The client's primary login: everything, including billing |
| Account admin | sub-account | Everything except billing |
| Team member | sub-account | Dashboard only; modules come one by one (membership overrides). Custom code on pages comes with the Pages module |
| Client reviewer | sub-account | Project Studio view, comment and approve; reports read-only; no CRM |

Custom roles (phase 2) are `roles` rows with an `agency_id`, cloned from a system role and edited.
Edits apply to everyone who holds the role. Client accounts can keep their own roles too (see "Client account roles").

## Where people land
Three separate levels, like GoHighLevel. `/` sends each person to their own place (`landingPath` in
`packages/core/src/tenancy.ts`, from the same one-query workspace list the app frame uses):

| Level | Who | `/` goes to |
| --- | --- | --- |
| Super admin | a `platform_admins` row | `/admin` (the super admin area) |
| Agency | an agency-wide membership (owner or staff) | `/agency/<id>`, or the chooser `/workspaces` with several agencies |
| Client account | only client-account memberships | `/s/<id>`, or `/workspaces` with several accounts |
| Nobody yet | none of the above | the welcome page: set up an agency, or wait for an invitation |

People at the client-account level never see agency wording: no "All workspaces", "Agencies" or "Client accounts" in
the switcher, user menu or sidebar, and no agency name under their account. With one account they have no chooser at
all (`/workspaces` sends them back into it). With several, `/workspaces` is a plain "Your accounts" list
("All accounts" in the menus). Agency people and the super admin keep "All workspaces" (`/workspaces`), with agencies
and client accounts grouped by agency. Someone in a single agency who isn't platform staff (`soleAgency`) has no
chooser either: `/workspaces` sends them to the agency's dashboard (Client accounts), and the sidebar and user menu show
no "Workspaces" / "All workspaces" (pages outside a workspace, like My profile, show "Back to <agency>" instead), and
neither does the account switcher's footer. The wording comes from `homeLevel` / `homeLink` / `soleAgency`, worked out once in
`AppShell` (`sections="home"` for pages outside a workspace).

### Account switcher

The block at the top of the sidebar (`AccountSwitcher`, `components/shell/account-switcher.tsx`) opens a panel built
for agencies with hundreds of clients, like GoHighLevel's:

- **Search** at the top, focused when it opens ("Search for a sub-account"; "Search your accounts" for client-account
  people). It matches part of the name, the business address (Settings → Account) or the agency name, in any case
  (`matchAccounts` in `@asr/core/account-match`, shared by the browser and the server). Arrow keys move, Enter opens,
  Escape closes (and gives focus back); a click outside or leaving the page closes it too. "No accounts match" when
  nothing does.
- **Switch to Agency View** for agency people (their agency, or the one being visited); with several agencies, an
  **Agencies** list instead (a support visit shows "Support visit · ends <time>").
- **Recent:** the last three client accounts the person opened (once they have more than three), the open one checked.
  Opening a client account records it (`recordRecentAccount`, from the account frame; no write when it's already first).
- **All accounts:** every account with its first letter, name and address on one line (or the agency's name when they
  work in several agencies), pinned ones first in pin order, then by name. The pin button pins or unpins
  (`setAccountPin`, up to 100, only accounts the person can open). Rows are drawn 60 at a time as the list scrolls.

Pins and recents are the person's own preferences (`user_preferences.prefs.accountPins` / `recentAccounts`; RLS: only
their row), so they follow them to every device and to the MCP connector (`list_account_switcher`, `pin_account`).
Every page carries only the first 30 accounts plus the open, pinned and recent ones; the full list (up to 1,000, the
person's own RLS read) loads when the switcher opens (`switcherAccountsAction`), and with more than that the search
runs on the server as they type. The agency home (`/agency/<id>`) shows 60 client cards a page, with Previous / Next
and a search box (`pageSubAccounts`).

## Memberships

`memberships(user_id, agency_id, sub_account_id, role_id, data_scope, status)`:

- **Agency-wide when `sub_account_id` is null** (agency owners and admins). Assigned staff get one
  row per client account.
- `membership_overrides(membership_id, permission_key, effect)` adds `allow` or `deny` for one key.
  Deny wins.
- `data_scope` (`all` | `team` | `assigned`) is independent of the role and applies to admins too.
  Assigned covers the user's own contacts, deals and appointments, and those contacts'
  conversations.

### Phase 1 backfill and sync

The existing team tables stay the source of truth in phase 1, so invites, sign-in (password, magic
link, Google) and sessions are untouched. Triggers on `agency_members` and `sub_account_members`
keep `memberships` in step, and the migration ran them once for everyone already on a team.

| Today | Membership |
|---|---|
| Agency owner | Agency owner (agency-wide) |
| Agency staff (they manage every client account today) | **Agency admin** (agency-wide); the UI label is now "Admin" |
| Sub-account admin | Account admin |
| Sub-account user with modules | Team member, plus `allow` overrides for every non-sensitive key of each module |

A custom role set later is kept when the legacy row changes. From phase 2, permission settings write
memberships directly.

## `app.can(sub_account_id, permission_key)`

```
allowed = key exists
       && (not superadmin_only || switched on for the agency)
       && some active membership covering the sub-account (agency-wide or this one) grants it
              (role has it or override allows, and no override denies)
       && (key is "<module>.view" || they can open the module)
       && every feature gating the key is enabled in the sub-account (phase 3)
       && the sub-account isn't paused (SaaS mode), unless the membership is agency-wide
       && the agency isn't paused for a failed ASR payment (agencies.billing_paused_at)
then rows are filtered by app.in_scope(sub_account_id, module, owner_user_id)
```

- **`app.can_agency(agency_id, key)`** answers agency-level keys, from agency-wide memberships only.
- **`app.data_scope(sub_account_id)`** returns the widest scope among the user's memberships.
- **`app.in_scope(sub_account_id, module, owner_user_id)`** is true for `all`, or when the record is
  the user's own. `team` fails closed until teams exist (phase 2).
- **`app.my_permissions(sub_account_id)`** lists the keys, for menus and buttons.
- All of these are SECURITY DEFINER functions granted to `authenticated` only. Visitors can't call
  them.
- **Platform staff have no bypass in `app.can`.** Since phase 5 they reach tenant data only through a
  support grant (below).

### Dual-run

In phase 1 the existing policies still use `has_module()` / `can_manage_sub_account()`.
`packages/core/test/hierarchy.test.ts` checks that `app.can(sub, '<module>.view')` equals
`has_module(sub, module)` for every team member, client account and module, so phase 2 can switch
policies to `app.can(...) AND app.in_scope(...)` module by module, safely.

## Phase 2: memberships are the source of access

The existing helpers now read memberships, so every existing policy follows `app.can` and the
roles. (Platform admins kept blanket access until phase 5 replaced it with support grants.)

| Helper | Now means |
|---|---|
| `has_module(sub, module)` | `app.can(sub, module || '.view')` |
| `can_manage_sub_account(sub)` | `app.can(sub, 'settings.edit')` |
| `is_agency_member(agency)` | An active agency-wide membership |
| `is_agency_owner(agency)` | `app.can_agency(agency, 'billing.manage')` |
| `is_sub_account_member(sub)` / `is_sub_account_admin(sub)` / `has_sub_account_in_agency(agency)` | From sub-account memberships |

The app's own access (`getSubAccountAccess`, `getAgencyAccess`, `getWorkspaces`) is resolved from
memberships and `app.my_permissions`. Menus show the modules a person can open.

### Data scope

Scope is enforced in policies on contacts, contact notes, deals, conversations, messages and
appointments, so dashboards and reports are filtered too. A record is in scope for:

| Scope | Records |
|---|---|
| `all` | Everything |
| `assigned` | Records whose people include the user: a contact's owner (`contacts.owner_user_id`, which now defaults to whoever creates it) and assignees (`contact_assignees`); a deal's owner; a conversation's or appointment's assignee. A record also follows its contact's people. |
| `team` | Their own records, and records whose people include someone on one of the user's teams (`teams`, `team_members`; see "Teams" below) |

Adding a record needs only the module.

### Teams

A client account's teams are set up on its **Team** page (the Teams card) or with MCP `list_teams` / `save_team` /
`delete_team`. Anyone who can change the account's team (`users.manage_users`) adds, renames and deletes teams and
picks who is on them; people with "See the team" (`users.view`) see them. Only people who work in the account (on its
own team or the agency's, `app.can_host_for`) can be put on a team; the `team_members_write` policy checks that too
(migration 0635). Teams only matter for people whose records setting is "Team records only": until they're on a team,
they see just their own records. Deleting a team takes nobody's access away.

Round robin bookings give the lead to the booked team member: they're added to the contact's people
(`contact_assignees`, role `round_robin`). Depending on the calendar's "Assign the lead" setting,
they also become the contact's owner and its open deal's owner. So a rep with scope `assigned` sees
the contact, its deal and its conversations, not just the appointment. See docs/CALENDARS.md
"Assigning the lead (round robin)".

### Permission settings (checked SQL functions; no direct writes to memberships or roles)

| Function | What |
|---|---|
| `app.set_membership(id, role, scope, status)` | Role, data scope, active or suspended |
| `app.set_membership_override(id, key, allow\|deny\|null)` | One exception |
| `app.copy_membership_permissions(from, to)` | Role, scope and exceptions |
| `app.assign_staff(agency, user, sub, role\|null)` | Agency staff in assigned client accounts (Manager, Staff, custom agency roles) |
| `app.set_agency_wide(agency, user, role\|null)` | Every client account, or assigned ones only |
| `app.create_role` (clone), `app.update_role`, `app.set_role_permission`, `app.delete_role` (with a replacement when in use) | Agency custom roles; edits apply to everyone who holds the role. Client accounts' own roles: see "Client account roles" |
| `app.save_system_role(agency, role, keys, dismiss_new)`, `app.reset_system_role(agency, role)` | The agency's own version of a system role, and Reset to default. See "Editing system roles" |
| `app.set_agency_superadmin_key(agency, key, on)` | **Platform owner only** (`platform_admins.role = 'owner'`) |

Rules enforced in the database:
- You manage people where you hold `team.manage` (agency) or `users.manage_users` (that account).
- Never your own membership.
- Never someone who outranks you, or a role above your own rank.
- An allow (or a key in a custom role) only for a key you hold yourself.
- Super-admin-only keys only after the platform owner switched them on for the agency.
- System roles change only per agency (`app.save_system_role`); the built-in keys stay the same for everyone else.
- The Agency owner role always keeps `sub_accounts.view` and `team.manage` (`app.owner_role_locked_keys()`).

### Screens

| Screen | What |
|---|---|
| Client account → Team | **Add user** with a role (picking one fills the modules and records setting, still tweakable). **Permissions** per person: role, records they see, status, every module and key (role default / allow / deny), copy from someone. Assigned agency staff are listed too. |
| Client account → Team → Roles | The account's own role templates (create, rename, edit, delete with a replacement), plus the agency's and the built-in ones to view or clone. See "Client account roles" below. |
| Agency → Roles | System roles (edit for the agency, **Edited** badge, **Reset to default**, new built-in keys to add or keep off) and custom roles (clone, rename, edit the matrix, delete with a replacement, push client roles to every client account), plus the super-admin-only list (switchable by the platform owner only) |
| Agency → Team | **Add user** and **Change role** with Owner, Admin or any other agency role (see "Agency sections"); **Client accounts** per person: every account with one agency role, or only the accounts you choose, each with its own role |
| Contact page | **Owner** picker |

## Editing system roles

An agency can change a system role's permissions for itself on Agency → Roles (or with the MCP tools
`update_agency_role` and `reset_agency_role`). Other agencies keep the built-in version.

| Piece | What |
|---|---|
| `agency_role_edits(agency_id, role_id, permissions, base_permissions)` | One row per system role an agency changed. `permissions` replace the role's `role_permissions` keys for that agency. No row: the built-in keys apply. Read by agency members (and people in its client accounts); written only by the functions below |
| `app.role_keys(role, agency)`, `app.role_has(role, agency, key)` | A role's keys in an agency, edits first. Private helpers; `membership_grants`, `my_permissions`, `actor_holds_role`, `accept_invitation`, `create_role` / `create_sub_account_role` (cloning copies the agency's version), and the AI budget recipients read keys through them |
| `app.save_system_role(agency, role, keys, dismiss_new)` | Saves the agency's version. Who: the platform owner, or `team.manage` in the agency for a role at or below their own rank. Keys must fit the role's level, new keys must be held by the editor, super-admin-only keys must be switched on for the agency. Saving exactly the built-in keys deletes the row (back to default) |
| `app.reset_system_role(agency, role)` | Reset to default: deletes the row |
| `app.system_role_editable(agency, role)` | Whether the signed-in person can change it (the Roles page uses it to show Edit or View) |

No lockout: the Agency owner role always keeps `sub_accounts.view` and `team.manage` (`app.owner_role_locked_keys()`,
`AGENCY_OWNER_LOCKED_KEYS` in the catalog), so someone can always manage roles and the team.

Updates: an unedited role follows the built-in keys, so permissions added in later updates reach it. An edited role
keeps its own list; `base_permissions` records the built-in keys the agency has seen. Built-in keys that are in neither
list are "new" (`newDefaults` in `listRoles`): the Roles page marks them **New** with **Add them** (save them in) or
**Keep them off** (`dismiss_new`: mark the current built-in keys as seen). Saving folds any built-in key the agency
switched on into `base_permissions`.

## Agency sections

Every section of the agency menu has a "see it" key, so an agency can have staff who see only some of it (for example
My board, Projects, Team chat and Meta Ads, plus every client account). The keys are `agency_sections.<section>`
(`AGENCY_SECTION_KEYS` in the catalog, migration 1426): `clients` (the Client accounts list, the agency home),
`board`, `projects`, `chat`, `plans` (Plans & features), `templates`, `prospecting`, `meta_ads`, `reports`, `revenue`
(SaaS income), `activity`, `team`, `roles`, `client_tickets`, `support_access`, `help`, `ai_spend` and `usage`
(Plan & usage). Client delivery, AI settings and AI skills keep their keys (`client_delivery.manage`,
`ai_settings.manage`, `ai_skills.manage`); Agency settings and Email sending stay agency owners only, except the settings page's
WhatsApp OTP card (`whatsapp_otp`, `team.manage`: owners and admins) and AI answer check card (`ai_lead_check`,
`ai_settings.manage` or `team.manage`; docs/FORMS.md "Who may use it"). The Roles grid
shows them under **Agency sections**.

| Piece | What |
|---|---|
| `canSeeAgencySection(access, section)` (`packages/core/src/agency-sections.ts`) | The one check: platform staff on a support visit see everything, owner-only sections need role owner, the rest need the key in `getAgencyAccess(...).permissions` (`app.can_agency`) |
| Sidebar (`app/agency/[agencyId]/layout.tsx`) | Shows only the sections the person can see; empty groups are dropped |
| `requireAgencySection(agencyId, section)` (`lib/session.ts`) | Every agency page: without the section, `/agency/<id>/no-access` ("You don't have access"). The agency home without `clients` goes to the person's first section (`firstAgencySection`) |
| `assertAgencySection(agencyId, section)` | Every agency server action: refuses with `NO_AGENCY_SECTION`. Route handlers (SaaS income export, email usage CSV) answer 403 |
| `AGENCY_TOOL_SECTIONS` (`lib/mcp/agency-sections.ts`) | The section of every MCP tool that takes `agency_id`; the registrar refuses the call the same way. Tools in `AGENCY_TOOLS_UNGATED` keep their own check (platform staff, owner-only settings); `test/agency-sections.test.ts` checks every tool is in one or the other |

Defaults (1426, additive): Agency owner and Agency admin have every section, so existing people see no change; Agency
manager and Agency staff have `board`, `projects` and `chat`. Agencies' edited versions of these four roles and their
existing custom agency roles got the same keys. The Agency owner role always keeps `clients`, `team` and `roles`
(`app.owner_role_locked_keys()`).

Agency roles other than Owner and Admin: the Team page's **Add user** and **Change role** offer every agency role
(Agency manager, Agency staff and the agency's custom ones). Picking one makes the person agency staff
(`agency_members.role = 'staff'`) with an agency-wide membership of that role (`setAgencyMemberAgencyRole`:
`set_agency_member_role` then `app.set_agency_wide`), so they work in every client account with the role's client
permissions and see the role's agency sections. Invitations carry the role (`invitations.role_id`, checked by
`app.check_invitation_role`: an agency-level role of this agency or a system one, not Agency owner, no higher than the
inviter's) and `app.apply_invitation` gives it. MCP: `invite_agency_member` and `set_agency_member_role`
take `role_id`; `create_agency_role` / `update_agency_role` set the `agency_sections.*` keys.

Agency staff given only some client accounts (an agency role on each account, `app.assign_staff`, no agency-wide
membership) also get the **Client Hub** for those accounts: `getAgencyHubAccess` (`packages/core/src/tenancy.ts`) lets
them into `/agency/<id>` with `assigned: true`, where `canSeeAgencySection` shows only `chat`. In the database
`app.comm_team_on(sub)` (an agency-wide member, or an agency-level role on that account) decides the team side of a
client's chat, projects, client DMs and calls, and `app.comm_hub_member(agency)` lets them open the rail, which lists
only their clients (no Internal Team, groups or team notes). Projects live in the Client Hub; `/agency/<id>/projects`
redirects there. See docs/COMM-HUB.md "Who sees which clients".

## Client account roles

A client account's admins (`users.manage_users` there) keep their own role templates, e.g. *Sales closer*
(contacts, opportunities, conversations) or *Media buyer* (Meta Ads). They're `roles` rows with
`sub_account_id` set (level `sub_account`, never system), seen only by people who can open that account.

| Column | What |
|---|---|
| `roles.sub_account_id` | The client account a role belongs to (composite key with `agency_id`) |
| `roles.data_scope` | The records setting the role fills in (null: set per person) |
| `roles.pushed_from`, `roles.push_default` | A client account's copy of an agency client role; agency client roles copied into every client account |
| `invitations.role_id`, `invitations.data_scope` | The role picked in an invite |
| `invitations.phone` | The invited person's phone, their sign-in WhatsApp number once they accept (docs/ARCHITECTURE.md "Phone numbers on invitations") |

| Function | What |
|---|---|
| `app.create_sub_account_role(sub, name, clone_from, data_scope)` | Clone a system role, an agency client role or one of the account's own. Rank capped at the creator's; only keys the creator holds are copied |
| `app.save_role(role, name, data_scope, keys[])` | The whole role in one go; applies to everyone holding it (their records setting follows the role's when it has one). Returns how many hold it |
| `app.delete_role(role, replacement)` | Holders and pending invitations move to the replacement, which must fit each of their places and not outrank the person deleting. `app.delete_role(role)` refuses a role in use |
| `app.set_role_default(role, on, overwrite)` | Agency: copy a client role into every client account now and into new ones (trigger `copy_default_roles` on `sub_accounts`). `overwrite` brings existing copies back in line; `on = false` only stops new copies |
| `app.role_editable(role)` | Platform owner, the agency's `team.manage`, or the account's `users.manage_users` for a role not above their rank |

Rules, enforced in the database:
- Never above the creator: a role can't rank above them, and keys they don't hold can't be added (`app.set_role_permission` / `app.save_role`).
- A client account's role can only be given in that account (`app.role_fits`), in memberships and invitations.
- Giving a custom role in a client account (Permissions sheet or invite) needs every key of it (`app.actor_holds_role`), so a client admin can't hand out an agency role with billing keys they don't have. The agency owner can.
- An invitation with a role is checked by the `check_role` trigger on `invitations` (same rules as `app.set_membership`).
- Accepting an invite with a role: the membership takes the role and its records setting; the invite's module ticks are the tweaks (a module the role lacks is allowed, a role module left unticked is denied; dashboard, media, settings and users aren't offered as ticks).

The role list in Invite and in the Permissions sheet is `listSubAccountRoles`: built-in, the agency's client roles
and the account's own (an agency role the account has a copy of shows as the copy). MCP: `list_roles`,
`create_role` and `invite_team_member` (sub-account scope).

## Phase 3: plans and feature gating

A **feature** (`features`, seeded from `FEATURES` in the catalog) gates a module (every
`<module>.*` key) or one key (`whatsapp_qr` gates `conversations.whatsapp_qr`). Each feature is:

| State | What people see |
|---|---|
| `enabled` | Works |
| `locked` | Shown in the menu under **Upgrade**; the page explains it isn't in the plan |
| `hidden` | Gone from menus and pages |

Locked and hidden both fail `app.can`, so the module's policies close its data and its writes.

### How the state is resolved

```
agency entitlement = platform owner's override (agency_feature_overrides)
                  ?? the agency's platform plan (plans.level = 'agency', key = agencies.plan)
                  ?? features.default_state
account state      = its own setting (sub_account_features)
                  ?? its client plan (sub_accounts.plan_id → plan_features)
                  ?? enabled
effective          = the lower of the two (hidden < locked < enabled)
```

The cap is applied when the state is read, so no row below the agency can reveal what the agency
isn't entitled to. The checked functions also refuse to save such a row.

| Function | Who |
|---|---|
| `app.set_agency_feature(agency, feature, state\|null)` | Platform owner |
| `app.save_client_plan`, `app.delete_client_plan` (only when unused), `app.set_plan_feature` | `saas_plans.manage` (agency owner, admin). Platform plans: platform owner |
| `app.set_sub_account_plan`, `app.set_sub_account_feature` | `saas_plans.manage` |
| `app.sub_account_feature_states(sub)` | Anyone in the account (menus) |

Platform admins keep tenant access until phase 5, but not to hidden or locked features.

**Screen:** Agency → **Plans & features**: the agency's entitlements (editable by the platform owner),
client plans (price, interval and per-feature state), and each client account's plan and one-off
changes. Options above the entitlement are disabled.

**Background jobs** follow the same states (migration 0310): while a feature is locked or hidden in a client
account, its jobs skip that account and the work waits until it's turned back on.

| Feature | While locked or hidden |
|---|---|
| Automations | Runs in progress pause (they carry on from the same step when it's back on); triggers start no new runs, and the action that fired the trigger still works |
| Conversations and broadcasts | Broadcasts and "Send later" messages wait |
| Webinars | Reminder emails to registrants aren't sent (a reminder whose window passes is skipped) |
| Social planner | Scheduled posts wait |

Checkout for client plans comes with onboarding (phase 4).

The AI connector covers client plans too (docs/MCP-TOOLS.md "Client plans and features"), through the same functions.

## Phase 4: onboarding

Every path runs `app.onboard_client_internal`, which:

1. creates a `kind = 'client'` (or `'internal'`) account on the chosen client plan, so the plan's
   features apply at once;
2. loads the template: the one picked, else the plan's (`plans.snapshot_id`);
3. adds the starter pipeline if the template brought none;
4. puts the owner on the account (docs/ARCHITECTURE.md "Adding people"; a checkout's buyer is invited by email). That
   gives the **Account owner** role (`invitations.membership_role = 'sub_owner'`);
5. records a `client_onboardings` row.

| Path | How |
|---|---|
| Manual | Agency → Client accounts → **New client account**: name, client or own workspace, time zone, plan, template, owner's email, phone and name (email and phone together or neither; `app.onboard_client`; needs `sub_accounts.create`, checks the agency's account limit) |
| From a template | The same form with a template picked |
| After checkout | In the agency's own (**internal**) account, a product can **sell a client plan** (`products.saas_plan_id`; only people with `saas_plans.manage`, only in internal accounts). When its order becomes paid on a **live** payment account (`test_mode = 0`), the `onboard_on_order_paid` trigger creates the account. The webhook or return page then issues the owner's invitation once (`app.onboarding_issue_invite`, `app.subscription_onboarding_invite` for subscriptions) and emails it, linking to the agency's own app domain once it's live (otherwise `APP_URL`), like every other invite (1204). |

**Checkout is idempotent.** The trigger only fires when an order turns paid, and
`client_onboardings` is unique on (agency, source, order id), so webhook retries and the return page
change nothing.

**Nothing happens** for unpaid, failed or test-mode orders, or for products that don't sell a plan:
those buyers become contacts as before.

**Flagged instead of created:**
- A buyer whose email is already a user in the agency, or who was already onboarded: `duplicate`.
- An agency at its account limit: `failed`, while the payment still counts.

These show under **Needs attention** on Client accounts until dismissed.

**Request upgrade:** a locked feature's page has a button (`app.request_upgrade`, once per feature
until resolved). The agency sees it under Needs attention. Client self-upgrade comes later.
Converting an existing account to a plan: Agency → Plans & features → client accounts.

### SaaS mode: selling client accounts on a subscription

The agency sells client accounts from its own (**internal**) workspace, where its Razorpay or
Stripe keys are. A product there can sell a client plan as a one-time price, a **subscription**
(optionally with a free trial) or **instalments**. Agency → **Plans & features → Sell client
accounts** lists these products with their checkout links, how many accounts each pays for, and
the grace period.

| Event | What happens |
|---|---|
| First charge, or a free trial starts | `saas_subscription_sync` (trigger on `subscriptions`) runs `app.saas_onboard_subscription`: a new account on the plan (live payment accounts only), linked by `sub_accounts.billing_subscription_id`. `client_onboardings.source_ref` is `subscription:<id>`, so renewals never create another. The server then issues the owner's invitation once (`app.subscription_onboarding_invite`) and emails it. |
| The same buyer subscribes again after their account was paused | Their paused account is relinked to the new subscription, moved to its plan and turned back on. No new account, no new invitation. |
| A payment fails (`past_due`) | `billing_paused_at` = now + the agency's grace period (`agencies.client_grace_days`, 0–60, default 0: "Pause straight away (recommended)"), reason `payment_failed`. With a grace period, everyone sees a warning until then. |
| The subscription is cancelled | Paused now, reason `cancelled` (a cancellation at the period end arrives when the period ends). |
| A payment goes through, or the instalments are all paid | A `payment_failed` pause is cleared. |
| A plan change to another product that sells a client plan | The account moves to that plan. |
| Agency pauses or resumes by hand | Client accounts → **Pause account** / **Resume account** (`app.set_client_paused`, Client plans permission). Reason `manual`; payments don't undo it. |

**Paused** means `billing_paused_at <= now()`, worked out when it's read, so no job has to run when the
grace period ends. `app.can` then refuses memberships of that account, so the client's people see a
"This account is paused" page and their data is closed. Agency-wide memberships (owner, staff) keep
access and see a banner. Published pages, forms and bookings keep working.

#### Paying for an existing account

A client account made by hand (or one moving up, say to Growth at ₹7,000 a month) pays for a plan
without a second account being created. The checkout link carries a signed token,
`/pay/<product>?for=<token>` (`packages/core/src/saas-plan-link.ts`): `<account id>.<expiry>.<HMAC>`
keyed from `APP_ENCRYPTION_KEY`, the signature also covering the product, valid 30 days.

- **Where the links come from.** Agency → Client accounts → the account's **…** menu → **Payment link**
  (Client plans permission): pick one of the agency's client plan products on sale and copy the link. The
  account's own people with the **Billing** permission (the owner, by default) get Settings → **Billing**:
  their plan, the subscription paying for it, and **Pay for plan** / **Change plan** for each client plan
  product, opening the same kind of link. Someone locked out of an account paused for a failed payment or
  an ended subscription sees the plans on the "This account is paused" page. MCP:
  `get_client_plan_payment_link`. The server signs a link only after `app.saas_plan_options` answered
  for the person (agency: `saas_plans.manage`; account: `settings.billing`, or that membership's Billing
  permission while it's paused for `payment_failed` / `cancelled`).
- **The checkout.** The page checks the token (`app.saas_checkout_target`, withService) and shows
  "Plan for <account>", prefilling its owner's name and email; a tampered, expired or foreign token shows
  why instead of the form. Starting the payment checks it again before the provider is asked, and
  `app.set_checkout_target` stores the account on the pending order or subscription
  (`orders.target_sub_account_id`, `subscriptions.target_sub_account_id`), checking it once more.
  The account must be one of **the product's agency's live client accounts** (never an internal
  workspace or another agency's account), and must not already have a **live plan subscription**
  (`active` or `past_due`): change or cancel that one instead. Payment options aren't offered on a
  `?for=` checkout.
- **Paid.** Live payment accounts only, as before. `app.on_order_paid_onboard` (one-time) and
  `app.saas_onboard_subscription` (subscriptions and instalments) call `app.saas_attach_plan` instead of
  `app.onboard_client_internal`: the account's `plan_id` becomes the product's plan; a subscription becomes
  its `billing_subscription_id` (a one-time payment clears it); a `payment_failed` or `cancelled` pause is
  lifted, a `manual` one stays. `client_onboardings` gets a row with status **attached** (source_ref the
  order id or `subscription:<id>`, so retries do nothing) and no invitation, since the account already has
  its people. From then on `saas_subscription_sync` treats it like any account a subscription created:
  past due, cancelled, paid again and plan changes behave the same.
- **When it can't be attached** (the account was deleted, or another plan subscription went live for it
  first) the payment is kept and the agency sees it under **Needs attention** ("Paid, plan not added to
  …") to sort out by hand or refund.

Without `?for=`, a checkout creates a new account exactly as before.

### Paused for a failed payment (ASR billing the agency)

When a renewal of the agency's own ASR plan fails (Razorpay `subscription.pending`; Stripe
`invoice.payment_failed` on a renewal), `app.agency_billing_pause` (app_service, run from the
verified billing webhook) sets `agencies.billing_paused_at` and saves the provider's pay link
(https only, on `agency_subscriptions.pay_url`, which only owners can read). A first payment that
never went through (a `pending` subscription, or Stripe's `subscription_create` invoice) doesn't
pause anything.

- `app.can` (and `app.my_permissions`) refuse every membership of the agency's client accounts,
  agency-wide ones included. `app.can_agency` is untouched, so the agency pages keep working.
- Agency pages show a red banner; owners get **Pay now**. Client-account pages show
  **Paused: payment failed** instead: owners get Pay now and Plan & usage, staff are told to ask the
  owner, and the client's own people see "paused, contact <agency>" (no ASR billing details).
- Plan & usage shows "Payment failed on <date>. Pay now".
- Owners are emailed the pay link once per failure (platform Resend sender,
  `billing_pause_emailed_at`; retried on the next failure event if sending failed).
- Published pages, forms, bookings, automations and background jobs keep running.
- A charge or an active status clears the pause straight away. A cancellation (or Razorpay giving
  up) drops the agency to Free as before and clears the pause too.
- Platform admins see paused agencies in `/admin`; the MCP shows it in `list_all_agencies`
  (`billingPaused`), `get_workspace` and `list_agency_clients`. A platform support visit is not blocked.

**SaaS income** (Agency → **SaaS income**, `/agency/<id>/revenue`): what the agency earns from products
that sell a client plan in its own workspace, with the same date range and comparison as the client
Revenue report (docs/PAYMENTS.md "Revenue report"): client accounts sold (checkout onboardings that
created an account), net and gross income with GST, one-time vs recurring, refunds, MRR/ARR,
expected revenue for 30/60/90 days, paying subscriptions, trials, paused accounts (now, and those
still in their grace period), cancellations with lost MRR and churn, failing payments, accounts by
plan, month on month, renewals and a CSV. Sales are read with the viewer's own permissions (RLS on
the workspace's orders and subscriptions); the account counts come from `sub_accounts`, which agency
members can see. Agency → **Reports** (client accounts side by side) uses the same date picker.

Signed-in people can update only `sub_accounts.name` and `timezone` directly (column grants). Kind,
plan, status and billing state change only through the checked functions.

### Templates (v1; `snapshots` in the database)

Agency → **Templates** captures, from one client account:
- custom fields and values;
- pipelines and stages;
- forms;
- pages;
- funnels and their steps;
- automations.

Picking an item brings what it depends on: a funnel brings its pages, forms, automations, pipelines,
fields and values.

**Calendars, products and the brand kit** (1205, 1206) come along too:
- The calendars and products the captured items use: any of the source account's calendars or products whose id is
  in a page, form, automation or funnel, plus the products those use (a calendar's paid booking, order bumps, upsells,
  downsells, payment options). Not every calendar and product in the account (`app.snapshot_add_dependencies`).
- The source account's brand kit: colours, page font, tagline and tone of voice. The business name and the privacy and
  terms links are that business's own and stay out.
- Loading: each calendar and product gets a new id in the account, so every page, form, automation and funnel step
  that used it points at the account's copy. If the account already has a calendar with the same name, or a product
  with the same name, price, currency, billing and payment provider, that one is used instead and nothing is added.
- What a copy points at must be in the account, else it's left empty: a calendar's host only if they work in the
  account (or the agency), its lead pipeline only if copied; a product's course and community are left empty (not
  copied), and its client plan and Razorpay plan are never copied. Order bumps, upsells and downsells point at the
  copied products. A round-robin or collective calendar comes without its team: add people before using it.
- The brand kit goes only into an account that has none (a new account always); an account's own kit isn't changed.
- Pushing: calendars and products are added once (or matched); later pushes never change them, since prices and
  hours are the account's own. Templates saved earlier got their calendars, products and brand kit from their
  source account when this shipped, so pushing them points untouched copies at the account's own calendars and
  products.

The template is a frozen copy (`snapshots.contents`, max 5 MB). Deleting one is a soft delete
(`deleted_at`): it disappears from lists, plans stop loading it, and its name is free again. Loading it into a new account
(`app.apply_snapshot_internal`):
- gives every copied row a fresh id, and references between copied items follow (the id is swapped
  everywhere in the copy, including inside page and workflow JSON);
- unpublishes pages;
- sets automations and funnels to draft.

**Never copied:** contacts, conversations, payments, orders, connected accounts, domains, courses, webinars,
WhatsApp templates, calendar teams and blocked times, coupons.

**Loading into an existing account** (Templates → "Load into an account", `app.load_snapshot`, people with
`snapshots.manage`): the same copy, added next to what the account has. Nothing there is changed or removed:
custom fields and custom values whose key the account already has keep the account's own; a page address that's taken
gets `-2`, `-3`…; a taken funnel name gets `(2)`, `(3)`…. Loading twice adds a second copy. Automations with an inbound
webhook get a new key in every copy (keys are unique everywhere), in new accounts too.

### Pushing updates

Every copy a template makes (in a new account, or with "Load into an account") is remembered in `snapshot_copies`:
which template row it came from, the template's version, and a hash of the copy's content. Accounts made before this
existed have no copies on record; load the template into them once to start.

- **Refresh** (Templates → "Refresh from <account>", `app.refresh_snapshot`): saves the template again from its source
  account, the same kinds of items as before, as the next version. Nothing in other accounts changes yet.
- **Push update** (Templates → "Push update", `app.push_snapshot`, people with `snapshots.manage`, up to 100 accounts
  at a time, never the template's own account): brings the current version into the picked accounts. Each account is
  done on its own; one that fails is reported and the rest carry on.
  - A copy **nobody changed in the account** (its content still matches the hash) is updated from the template.
    References follow: an automation that uses the template's form points at the account's copy of that form.
  - A copy **changed in the account** is kept as it is ("kept").
  - **Switched-on or paused automations** and **published funnels** aren't touched, and a published funnel gets no new
    steps ("left alone").
  - **Pages** get the new draft. A published page keeps its address, title and published content, so visitors see the
    change only when someone publishes it again.
  - **Forms, custom fields, custom values and pipelines** have no draft: their updates show at once.
  - New template items are added as drafts, the same as loading. A copy the account deleted is added again.
  - Nothing is ever deleted, and keys, addresses, funnel names, statuses, checklists and webhook keys are never
    overwritten (`app.snapshot_fixed_columns`).

`snapshot_copies` is read by people who manage the agency's templates (RLS); only the template functions write it.

### Share links

GoHighLevel's snapshot share links: one agency hands a template to another agency.

- **Share** on a template (people with `snapshots.manage`, `app.share_snapshot`) turns on a link,
  `/templates/shared/<token>` (a random 64-character token stored as `snapshots.share_token`; agency members can read
  it, as they can the template itself). **New link** makes another and the old one stops working; **Stop sharing**
  turns it off. Deleting the template stops the link too.
- Opening the link (signed in; signed-out visitors sign in first) shows the template's name, description, what's in
  it and the sharing agency's name (`app.snapshot_share_info`, granted to `authenticated` only, nothing else of the
  template). **Import template** copies it into one of the person's agencies where they have `snapshots.manage`
  (`app.import_shared_snapshot`); Templates → **Import from a link** does the same with a pasted link.
- The copy is the template as it is when imported; later refreshes of the original don't reach it. It's listed as
  "Imported from <template> · <agency>" (`imported_from`), has no source account (so no Refresh), and loads, starts
  accounts and pushes like any template. A name the agency already uses gets " (shared)", then a number.
- Left out of the copy (`app.snapshot_scrub_secrets`): webhook steps' signing secrets, custom webhook header values and
  custom values' values (keys and names stay, values empty for the importer to fill in). The original accounts' and
  agency's ids are replaced with the nil id. The template's calendars, products and brand kit come with it (calendar
  hosts from the sharing agency are left empty when loaded); ids of things the template didn't copy (courses,
  webinars, people) stay and point at nothing in the importer's accounts, so re-pick them before switching
  automations on.

The AI connector covers templates too (docs/MCP-TOOLS.md "Agency templates"): list, create, load, refresh, push, share,
import from a link and delete, through the same functions.

**v1 gaps:**
- Copied automations and pages that point at things that still aren't copied keep pointing at the template
  account's items, so re-pick them before switching on: courses, webinars, WhatsApp message templates and assigned
  users. (Calendars and products are copied or matched, above.)

## Phase 5: support grants, log in as, audit

### Support grants (`support_grants`)

Platform staff see **no tenant data** without a grant. The platform owner is the exception: see
"Platform owner visits" below.

- **Who grants:** an agency owner or admin (`team.manage`), on Agency → **Support access**.
- **What a grant names:** one platform person, the whole agency or one client account, a duration
  (1 hour to 30 days) and an optional reason.
- **Extend or revoke:** both are available on that page. Revoking takes effect on the next request.
- **What a grant gives:** while it's live, the person sees and acts like an agency admin within it,
  through `app.platform_access(agency, sub)` and `app.platform_sub_access(sub)`. Every helper that used
  to let platform admins through now uses these.
- **What stays visible without a grant:** agency names, plans and sizes (`app.platform_agencies()`
  for the console), the platform's own per-agency settings (entitlements, super-admin keys), and staff
  profiles.
- **Platform console:** shows "Your support access" with links.

### Platform owner visits (`support_grants.kind = 'owner_visit'`)

Arhaan's decision: the platform owner (`platform_admins.role = 'owner'`) can open any agency or client
account at any time, without the agency granting access.

- **How (GHL-style):**
  - The super admin console lists every agency with its number of client accounts.
  - **Open** next to an agency calls `app.owner_open(agency, null, reason)` and goes to the agency.
  - The count links to `/admin/agencies/<id>`, which lists that agency's client accounts
    (`app.platform_agency_sub_accounts`, owner only: names, kind, created date and whether a visit
    covers each). **Open** there starts a visit to just that client account and goes to it.
  - Without a visit, agency pages show a prompt ("Open a visit") instead of empty lists, since RLS hides
    the data. Other platform staff are told to ask the agency for support access.
  - Other platform staff still need a grant.
- **Switcher:** an agency the person is visiting shows under Agencies as "Support visit · ends <time>"
  (`getWorkspaces`, role `support`). Client accounts are grouped by agency, the current agency's first.
- **What a visit is:** a `support_grants` row of kind `owner_visit` that the owner gives themselves. It
  lasts 4 hours, so every existing check (`app.platform_access` and the helpers built on it) works
  unchanged. Opening again starts a new visit.
- **Logged with the real actor:**
  - Each visit's start is in the agency's audit log with the owner as the actor ("opened the agency
    (platform owner visit)").
  - Changes made during the visit carry the owner as the actor.
  - Ending a visit early (`app.owner_close`, **End visit** in the console) is logged too.
- **Who sees visits:**
  - The agency's team sees them on Support access and in Activity.
  - A client account's admins see visits to their own account (`support_grants_select`). They still
    don't see the agency's grants.
- **What it doesn't do:** "log in as" still needs `users.impersonate` in that client account.

### Log in as (`impersonation_sessions`)

**Who can start it:** someone holding `users.impersonate`. It's a super-admin-only key the platform
owner switches on per agency; agency owners and admins then carry it. Not for someone who works in another agency
too, unless the person starting it owns that agency as well (migration 1534): the session carries all their rights, and
being added to a team takes no consent.

**How it starts:** on a client account's Team page, they **log in as** a member of that account who
ranks below them, through `app.start_impersonation`.

**The session:**
- lasts an hour, one per person at a time;
- its id sits in an httpOnly cookie;
- every request checks it as the real person (`app.resolve_impersonation`), and it ends when it
  expires or the permission is removed;
- requests then run as the target, with `imp` in the claims, so they can do exactly what the target
  can;
- `withUser` refuses an `imp` that isn't a live session (`app.assert_impersonation`).

**What everyone sees:** a banner on every page reads "You are viewing as X", with an **Exit** button.
Start, end and expiry are recorded on the session and in the audit log.

### Audit with the real actor

`audit_log.impersonator_user_id` is the real person when a change was made while logged in as
`actor_user_id` (`app.impersonator_id()` in `app.audit_row()`). Existing rows and readers are
unchanged.

Agency → **Activity** filters by person, by real person (log in as), by client account, by action,
and to "log in as" changes only. The feed shows "X (logged in as Y)".

## Phase 6: Project Studio rails

Project Studio is a sub-account module (`project_studio`): staff switch into the client account,
then open it. There are no cross-account lists. AI generators come later; these are the rails they
will use.

| Key | Who has it |
|---|---|
| `view`, `comment`, `approve` | Client reviewer (system role); staff and admins |
| `edit`, `send_for_review` | Staff and admins |
| `generate`, `edit_copy` | Super-admin-only: the platform owner switches them on per agency, then they're given one person at a time |

### Items, reviews, comments

- **`studio_items`:** a document for now (`item_type = 'doc'`, content is text and image blocks).
  People with `edit` write the draft directly: only title and content, and new items are always
  drafts.
- **Send for review** (`app.send_for_review`): freezes the draft into a `review_requests` row
  (`item_type` + `item_id`, so later pages or docs can hook in) and sets the item to `in_review`.
  A new round cancels an open one.
- **Comments** (`review_comments`) anchor to a text range (`{type:"text", block, start, end, quote}`)
  or an image region (`{type:"region", block, x, y, w, h}` in percent).
- **Copy edits in review** (`app.review_edit_copy`) change the frozen copy and need `edit_copy` (or
  `edit`). Without it, reviewers can only comment.
- **Decisions:** `app.review_decide` moves `in_review` to `approved` or `changes_requested` (needs
  `approve`). Approving sets `studio_items.approved_review_id`.
- **Downstream builders use only approved content:** `app.approved_content(item_type, item_id)` /
  `approvedContent()`. Never read a draft for page or workflow creation.

### No-login review links (`review_links`)

**Making a link:** `app.create_review_link(review, password?, days ≤ 14)` returns the token once;
only its sha256 is stored. An optional password is salted and hashed.

**Turning it off:** `app.revoke_review_link`. "New link" regenerates.

**What guests can do:** open `/review/<token>` (public), then view, comment and approve or request
changes, through `app.review_guest_open`, `app.review_guest_comment` and `app.review_guest_decide`
(granted to `anon`). Every call checks the token and password and acts only on that link's review.

**What guests can't do:** edit, see the CRM, or get a session.

**Errors:** unknown, revoked, expired and wrong-password links each say so clearly.

**Notifying reviewers:** "Send for review" emails reviewers a sign-in link and the no-login link.
WhatsApp is a share link (wa.me) for now.

## Custom menu links

An agency adds links to its client accounts' menus (agency Settings → Menu links): a report, its help desk, a
booking page. They show under **Links** in the sidebar, for everyone in those accounts.

| Column (`agency_menu_links`) | What |
|---|---|
| `label` | The name in the menu (up to 40 characters) |
| `url` | https only. `{{account.id}}` and `{{account.name}}` are filled in for the account it's opened from |
| `open_in` | `new_tab`, or `embed`: shown inside the app on `/s/<account>/links/<id>` in a frame (some sites refuse to be framed; the page says so and links out) |
| `sub_account_ids` | The client accounts it shows in; null = all of them, including new ones |
| `position` | Menu order (up / down arrows in Settings) |

Agency-owned (no `sub_account_id`), audited. Whoever has `white_label.manage` (owners) adds, edits, reorders and
removes them, up to 20 per agency. RLS: the agency's team reads them all; a client account's people read the ones for
all accounts and the ones listing an account they can open, never another client's. A trigger keeps a link with its
agency and only accepts that agency's own client accounts. The sub-account access query
(`getSubAccountAccess`) returns the account's links with everything else, so the menu costs no extra round trip.

The AI connector manages them too, by agency id or any of its client accounts' ids: `list_menu_links`, `save_menu_link`,
`move_menu_link`, `delete_menu_link`
(docs/MCP-TOOLS.md "Email signature and agency menu links").

## Deleting an agency or client account

Deleting never removes data straight away. It archives the place, which can be restored for 7 days
(`RESTORE_DAYS` in `packages/core/src/account-lifecycle.ts`). After that the jobs tick deletes it for good.

- **Who can do it.** An agency can be edited, archived and restored only by a platform admin, from `/admin`
  (`app.update_agency`, `app.archive_agency`, `app.restore_agency`). Its URL name (slug) never changes.
  A client account (sub-account) is archived and restored by anyone with `sub_accounts.delete` at the agency,
  or by the platform owner during an owner visit (`app.can_agency_on`). They do this from the card's "…" menu,
  from the account's Settings, or with the MCP tools `delete_client_account` / `restore_client_account`.
- **Editing client accounts** (`sub_accounts.edit`, "Edit client accounts", migration 1432). Agency staff whose role
  has it, and the agency's owners always (`app.can_edit_client_account`: `billing.manage` or `app.can_agency_on(...,
  'sub_accounts.edit')`), change an existing client account's name, time zone, kind (client ↔ internal,
  `app.update_sub_account`), who manages it (managed by the agency ↔ self-managed by the client,
  `app.set_sub_account_management`; docs/ONBOARDING-REVAMP.md §6) and the client's app access (the onboarding lock,
  `app.set_onboarding_lock`, which "Create client accounts" also passes so the new account dialog can lock a new
  account). The account's own people with `settings.edit` still change only its name and time zone (Settings →
  Account). Every role that had "Create client accounts" got it when it was added, custom agency roles included.
  Before, a custom agency role with the account's `settings.edit` but not the Settings module (`settings.view`) was
  refused, because `app.can` needs the module too. Archive and restore stay `sub_accounts.delete`.
- **Typed-name confirm.** Both archive functions compare the typed text with the exact name. The UI asks for it,
  and so does the database.
- **Blocks.** An internal workspace that sells client plans (`app.workspace_sells_plans`: an active product with a
  SaaS plan, or live client accounts paid for by its products) can't be archived or switched to `client`.
  A client account with a SaaS subscription can't be switched to `internal`. Archiving does not cancel
  any billing subscription; the dialogs say so.
- **What archiving does.** It sets `deleted_at` / `deleted_by`, switches the place's `memberships` to
  `archived` and revokes its support grants. A trigger on `memberships` then refuses any active membership in
  an archived place. `app.can` and `app.platform_access` treat the place as gone, so RLS hides all of its rows.
  Lists in `packages/core` filter on `deleted_at`. Public reads such as published pages, forms, checkout,
  calendars, webinars, custom domains and the chat widget return nothing. Senders such as broadcasts,
  automations, "send later" messages and `message_dnd` stop. Someone left with only archived access sees
  "This account was closed" after signing in.
- **Restoring** is possible within 7 days. It switches the archived memberships back to active. A client account
  can't be restored while its agency is archived, and it counts against the plan's client account limit.
  Archived client accounts are listed with `app.archived_sub_accounts` (on the agency page and through MCP
  `list_deleted_client_accounts`). Archived agencies are listed on `/admin`.
- **Purge.** `app.purge_archived()` (`app_service` only) runs from the jobs tick every 15 minutes, a few places
  at a time. It deletes each sub-account or agency archived 7 days ago, with cascading deletes and
  its audit rows, and writes one `purge` audit row. The tick then also deletes the place's files in Storage
  (`purgeOrphanFiles`: `app.orphan_storage_files` lists files whose first folder is an id that is no longer a client
  account or agency, and the Storage API removes them with the server key, up to 1,000 every 5 minutes). The cut-off is
  6 days 23 hours, so with the 15-minute tick everything is gone within 7 days (privacy policy).
- **YouTube data goes at once** (migration 0464). Archiving a client account or agency deletes its
  `youtube_connections` rows, and deleting a connection row (Disconnect, or the archive) clears every webinar's
  stored broadcast (`webinars.youtube`) in that account, plus its Video link when that was the broadcast's link.
  `disconnectYouTube` also asks Google to revoke the refresh token. ("Connect YouTube" itself was removed on 13 Dec 2026;
  live webinars take a pasted YouTube live link, docs/GOOGLE_OAUTH.md.)

## Tables

| Table | Purpose |
|---|---|
| `permissions` | The catalog (seeded) |
| `roles`, `role_permissions` | System roles (seeded) and agency custom roles |
| `memberships`, `membership_overrides` | Who has which role where, data scope, allow/deny exceptions |
| `agency_superadmin_keys` | Super-admin-only keys the platform owner switched on per agency |
| `platform_admins.role` | Platform owner / admin / support (existing table, new column; existing rows are owners) |
| `sub_accounts.kind`, `sub_accounts.status` | client or internal; active or suspended |
| `sub_accounts.management` | managed (by the agency, the default) or self (self-managed by the client: no chat with the agency, docs/COMM-HUB.md "Self-managed accounts") |
| `profiles.kind` | staff or customer |
| `teams`, `team_members`, `contact_assignees` | Teams and extra people on a contact (phase 2) |
| `features`, `plans`, `plan_features`, `agency_feature_overrides`, `sub_account_features`, `sub_accounts.plan_id` | Feature gating (phase 3) |
| `snapshots`, `client_onboardings`, `upgrade_requests`, `plans.snapshot_id`, `products.saas_plan_id`, `invitations.membership_role` | Onboarding (phase 4) |
| `sub_accounts.billing_subscription_id`, `billing_paused_at`, `billing_pause_reason`, `agencies.client_grace_days` | SaaS mode: the subscription paying for an account, and pausing |
| `orders.target_sub_account_id`, `subscriptions.target_sub_account_id`, `client_onboardings.status = 'attached'` | SaaS mode: a client plan paid for an existing account (signed `?for=` link) |
| `agencies.billing_paused_at`, `billing_pause_emailed_at`, `agency_subscriptions.pay_url` | The agency's own ASR plan payment failed: client accounts paused, owners emailed once, the provider's pay link (owners only) |
| `support_grants`, `impersonation_sessions`, `audit_log.impersonator_user_id` | Support access and log in as (phase 5); `support_grants.kind` marks platform owner visits |
| `studio_items`, `review_requests`, `review_links`, `review_comments` | Project Studio rails (phase 6) |

**Later phases:** `effective_permissions` (a cache; `app.can` computes inline until it's needed),
`portal_accounts`.

## Rules for new code

- **Tenant data:** check with `app.can(sub_account_id, '<module>.<action>')` in policies (from phase 2)
  and in server code.
- **New modules or actions:** add them to `permissions-catalog.ts` and paste a fresh seed into a
  migration. Never invent a role list somewhere else; Project Studio generators use this catalog too.
- **Customers** get portal accounts, never memberships.
