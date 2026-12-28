---
title: Agency team and roles
summary: Add people to your agency, choose whether they work in every client account or only some, and use built-in or custom roles to control exactly what they can do.
area: team
position: 30
---

Your agency team is the people who work for your agency, as opposed to each client's own team. You manage them on
**Team** (`/agency/<your agency>/team`) and control what they can do on **Roles** (`/agency/<your agency>/roles`).

Every person has:

- an **agency role** on the Team page: **Owner**, **Admin** or another agency role (Agency manager, Agency staff or one
  of your custom agency roles), which also decides which [agency sections](#agency-sections) they see;
- an **access scope**: every client account (with one agency role), or only the client accounts you choose (each with
  its own role);
- inside each client account, optional per-person exceptions and a records setting, set on that account's Team page.

## Who can use it

- **Add, rename, change someone's agency role, remove:** agency owners only. Admins can't, because changing roles would let
  them make themselves an owner. Everyone on the team can see pending invitations.
- **Change someone's sign-in email:** nobody but that person, on their own profile (see below).
- **Change where someone works (the Client accounts button):** people with "Invite and change agency staff" (agency
  owners and admins by default). Never for yourself.
- **Create and edit custom roles:** people with "Invite and change agency staff".
- Who sees the Team and Roles pages (and every other agency section) depends on their role: see
  [Agency sections](#agency-sections).

Your agency plan limits how many team members you can have, and pending invitations count toward it (see
[Plan and usage](/help/plan-and-usage)).

## The built-in roles

System roles come with the app and can't be deleted. You can change their permissions for your agency (see
"Change a system role" below) or clone them into a custom role.

**Agency roles (staff)**

| Role | What they can do |
|---|---|
| **Agency owner** | Everything in the agency and all its client accounts, including agency billing, white-label branding and domains, and editing AI skills. |
| **Agency admin** | Every client account, the agency team, templates, client plans, AI settings and client delivery. Not agency billing, white-label, moving accounts between agencies, exporting or permanently deleting agency data, or editing AI skills. |
| **Agency manager** | Works as an admin inside the client accounts they're assigned to (including managing that account's team). No billing, and no "log in as". |
| **Agency staff** | Works in the client accounts they're assigned to, with the non-sensitive rights of each module. No settings, no user management, no sensitive actions (deleting, exporting, refunds, connecting integrations and so on), except custom code on pages. |

**Client account roles** (used for each client's own team; see [Account team](/help/account-team))

| Role | What they can do |
|---|---|
| **Account owner** | The client's main login: everything in the account, including billing. |
| **Account admin** | Everything except billing. |
| **Team member** | The dashboard only; modules are added person by person. |
| **Client reviewer** | Project Studio view, comment and approve; reports read-only; social posts view and approve. No CRM. |

The Team page's **Owner** matches the Agency owner role, and **Admin** matches Agency admin.

## Add someone to the agency

1. Go to **Team** and click **Add user**.
2. Enter their **Name** (optional), **Email** and **Phone number** (both needed). They can sign in with a WhatsApp code sent to it, so make sure it's their own.
3. Pick a **Role**:
   - **Owner**: also manages the agency and team.
   - **Admin: every agency section**: works in every client account and sees every agency section except the owners'
     Agency settings and Email sending.
   - **Agency manager**, **Agency staff** or one of your custom agency roles (marked **(custom)**): works in every
     client account with that role's client permissions, and sees only the agency sections the role includes.
4. Click **Add to team**.

They're on the team straight away, with nothing to accept, and get an email with a link to sign in. They sign in with that
email address (a code, or Google). For someone new to ASR CRM the phone number becomes their WhatsApp sign-in number;
someone who already has an account adds it themselves in **My profile**.

People invited before this who never opened their link are listed under **Pending invitations** with their expiry date.
Signing in with the invited email puts them on the team, unless the link has expired. For each one you can:

- **Resend**: emails a fresh link.
- **Copy new link**: makes a new link to send yourself. The old link stops working.
- **Cancel invite**: the link stops working. You can invite them again later.

## Rename someone

On **Team**, click **Rename** next to the person's name, type the new name and click **Save name**. It changes their
name everywhere in the app. Their sign-in email isn't changed here: only they can change it, on **My profile** (see
"Change your sign-in email" below).

## Phone numbers

Under each person on **Team** you see their phone number, or **No phone number**. Automations' **Notify team** step sends
WhatsApp to it. Click **Add number** or **Change**, type it with its country code and click **Save number**. It's the same
phone as on their own **My profile**. Only an owner can change an owner's, and people who also work at another agency set
their own.

## Change someone's agency role

On **Team**, click **Change** next to the person's role, pick **Owner**, **Admin** or another agency role and click
**Change role**. Picking a role other than Owner also gives them every client account with that role. An agency
must always keep at least one owner: while there's only one, their row shows **The only owner** and has no **Change** or
**Remove** button. Make someone else an owner first.

## Choose which client accounts someone works in

1. On **Team**, find the person. The **Client accounts** column shows "All · <role>" or "<n> assigned".
2. Click the **Client accounts** button on their row.
3. In **Where <name> works**, pick one:
   - **Every client account** (including accounts created later). Choose the **Agency role** they have everywhere,
     for example Agency admin or one of your custom agency roles.
   - **Only the accounts I choose.** For each client account pick a role (for example **Agency manager** or **Agency
     staff**) or **No access**. They can't see the agency's other accounts or the agency pages and settings.
4. Click **Save**.

Tip from the screen: Agency staff get module access only; Agency manager can also manage the account and its team.

Inside a client account, the top of the menu shows your agency and the person's agency role, for example "ASR Media
Pro · Agency staff (limited)". If they were also added to that account's own team (for example as Account owner before
they joined the agency), it adds "+ Account owner here": they then have both roles' permissions in that account only.
To give them just the agency role there, remove them on that account's **Team** page.

## Agency sections

Each section of the agency menu has its own permission, under **Agency sections** in a role's permission grid:
Client accounts list, My board, Projects, Team chat, Plans & features, Templates, Client delivery, Prospecting, Meta
Ads, Reports, SaaS income, Activity, Team, Roles, Client tickets (the **Tickets** page), Support access, Help, AI
spend and Plan & usage. AI settings and AI skills follow "AI settings and keys" and "Edit AI generator skills"; **Agency
settings** and **Email sending** are for agency owners only.

Someone sees a section in the sidebar only when their role includes it. Opening a hidden section's address shows
**You don't have access**, and its buttons and AI tools refuse too. Without the Client accounts list, the agency home
opens their first section instead (they still work in the client accounts their role gives them).

By default **Agency owner** and **Agency admin** have every section, and **Agency manager** and **Agency staff** have My
board, Projects and Team chat. The Agency owner role always keeps Client accounts list, Team and Roles.

### Example: staff who see only some sections

1. On **Roles**, click **New role**, name it (for example "Agency staff (limited)") and start from **Agency staff
   (agency)**.
2. Click **Edit**, open **Agency sections** and switch on the sections they need, for example **Client accounts list**
   and **Meta Ads** (My board, Projects and Team chat come from Agency staff). Change its client account permissions
   if needed.
3. On **Team**, add them with that role, or use **Change** on their row. They work in every client account with the
   role's client permissions and see only those agency sections.

## Remove someone

On **Team**, click **Remove** on their row and confirm. They lose access to the agency and every client account it
covers straight away. You can invite them again later. You can't remove yourself (ask another owner), and the only
owner can't be removed.

## Change your sign-in email

Each person changes their own sign-in email, whether they're on the agency team or a client account's team; an owner
can't change someone else's.

1. Open **My profile** (or **My profile → Sign-in & security**).
2. Next to your email, click **Change email**, type the **New email** and click **Send confirmation link**.
3. Open the confirmation link sent to the new address. A link also goes to your current address: open both. Until
   then the page shows **Confirmation sent to** the new address, with **Resend** (once a minute) and **Cancel change**,
   and you keep signing in with the old email.

An address another account already uses is refused ("Another account already uses that email"). Once confirmed it's
the same account: your agencies, client accounts, roles and data all stay. The new email shows on Team pages, and
invitations still waiting for you move to it. The change is recorded in the Activity log. From an AI app connected
over MCP, use `request_email_change` (and `cancel_email_change`).

## Custom roles

On **Roles** you'll see two lists, **Agency roles (staff)** and **Client account roles**. Each role shows a **System** or
**Custom** badge, how many permissions it has and how many people hold it.

### Create a role

1. Click **New role**.
2. Enter a **Name** (up to 60 characters), for example "Front desk".
3. In **Start from**, pick the role to copy. The list shows whether each is an agency or client account role; the new
   role is the same kind.
4. Click **Create role**, then open it to change its permissions.

### Edit a role

1. Click **Edit** next to a custom role.
2. Rename it with the name box and **Rename**.
3. Switch permissions on or off in the grid. Each change saves straight away and applies to everyone with the role.
   Agency roles show agency permissions and client account permissions; client account roles show client account
   permissions only.

Permissions marked **Sensitive** (deleting, exporting, refunds, billing, connecting integrations, managing the team)
are off for staff unless you give them. You can only give permissions you hold yourself, and you can't make a role
rank above your own.

### Change a system role

The agency owner (and anyone with "Invite and change agency staff") can change the built-in roles for your agency.
Other agencies aren't affected.

1. Click **Edit** next to a system role (you see **View** for roles above your own).
2. Switch permissions on or off. Each change saves straight away for everyone with the role in your agency, and the
   role shows an **Edited** badge.
3. To undo your changes, click **Reset to default** and confirm. The role gets the built-in permissions back.

The **Agency owner** role always keeps "See client accounts" and "Invite and change agency staff", so someone can
always manage roles and the team.

When an update adds permissions to a built-in role, roles you haven't changed get them automatically. A role you
changed shows **New in an update** with the added permissions (marked **New** in the grid): click **Add them** to
switch them on, or **Keep them off**.

### Make a client account role a default

On a custom **client account** role, use **Default in every client account**:

1. Optionally tick **Also replace copies already in client accounts with this version**.
2. Click **Push to all client accounts**. Every client account gets its own copy of the role (new accounts too), which
   its admins can adjust. The message tells you how many copies were created and updated.
3. To stop, click **Stop adding to new accounts**. Copies already made stay.

### Delete a role

1. Open the custom role and click **Delete role**.
2. If people hold it, pick the role they move to in **Move them to**.
3. Click **Delete role**.

## The permissions catalog

Permissions are named `<module>.<action>`. Viewing a module is its on/off switch: every other permission of that module
also needs it.

**Agency permissions**

| Permission | What it allows |
|---|---|
| See client accounts | Open the client accounts list |
| Create client accounts | New client accounts |
| Edit client accounts | An existing account's name, time zone, kind, who manages it (managed or self-managed) and the client's app access (open or locked) |
| Delete client accounts (sensitive) | Delete and restore client accounts |
| Invite and change agency staff (sensitive) | Team access, roles, support access |
| Templates | Save, load, push and share templates |
| Client plans | Plans & features, pausing accounts, selling client accounts |
| White-label branding and domains (sensitive) | Agency branding, menu links, app domain |
| Agency billing (sensitive) | Your agency's own subscription |
| AI settings and keys (sensitive) | AI providers, models, prices, budgets |
| Edit AI generator skills (owner only) | Save new versions of AI skills |
| Connect Meta and link ad accounts (sensitive) | Connect, replace or disconnect the agency's Meta on the Meta Ads page, and link or unlink clients' ad accounts |
| See logins clients share in onboarding (sensitive) | View client logins from onboarding |
| Client delivery setup | Library folder template for new clients |

**Client account permissions** cover each module (Contacts, Opportunities, Conversations & Broadcasts, Calendars,
Pages, Funnels & Forms, Automations, Social planner, Meta Ads, Google Ads, Webinars, Reputation, Payments, Courses,
Community, Project Studio, Library, Docs & sheets, Reporting, Onboarding, Project overview, Settings and Users), with actions like view,
edit, delete and export.

### Super-admin-only permissions

The bottom of the **Roles** page lists permissions that only the platform owner can switch on for your agency. Until
then they show **Off** and do nothing for anyone. Once on, agency owner and admin roles carry them, and client roles
get them one person at a time. They are:

- Use unofficial WhatsApp (QR)
- Connect custom domains
- Log in as a team member
- Generate with AI
- Edit copy in review
- Move a client account to another agency
- MCP and API write tokens
- Export all agency data
- Permanently delete agency data

**Custom code on pages (head/body scripts)** isn't one of these: every role that works on pages has it by default. To stop
a role adding head or body code, untick it under **Pages, Funnels & Forms** in that role.

## Records each person sees

Inside a client account, each person also has a records setting: **All records**, **Their team's records** or **Only
records assigned to them**. With "assigned", they see only the contacts, deals and appointments they own or are
assigned to, and those contacts' conversations. It applies to admins too. You set it, along with per-person exceptions
(allow or deny one permission), on the client account's **Team** page under **Permissions**, where assigned agency
staff are listed as well. See [Account team](/help/account-team).

## Use it from AI apps (MCP)

- `list_agency_team`: the agency's team (owners and staff).
- `invite_agency_member`, `list_agency_invitations`, `resend_agency_invitation`, `revoke_agency_invitation`: invite
  people to the agency and manage pending invitations. Agency owners only.
- `list_agency_roles`, `create_agency_role`, `update_agency_role`, `delete_agency_role`: the agency's roles.
- `set_agency_role_default`: copy a client-account role into every client account.
- `list_agency_staff_access`, `set_staff_access`: which client accounts each team member works in.
- `set_agency_member_phone`: add, change or remove someone's phone number.
- `rename_agency_member`, `set_agency_member_role`, `remove_agency_member`: rename someone, make them an owner or
  admin (or give them another agency role with `role_id`), or remove them. Agency owners only; the agency always keeps
  an owner.
- `invite_agency_member` needs their email and phone number, and takes `role_id` (from `list_agency_roles`) to invite staff with an agency role other than
  Agency admin. `create_agency_role` and `update_agency_role` switch the `agency_sections.*` permissions on or off.
- Agency tools check the same sections as the menu: a tool for a section the person's role doesn't include refuses
  with "You don't have access to this part of the agency."
- `list_roles`, `create_role`, `invite_team_member`, `list_team`: roles and team inside one client account (see
  [Account team](/help/account-team)).

## Troubleshooting

- **"Only agency owners can manage the agency team."** Admins can't add, change Owner/Admin or remove people. Ask an
  owner.
- **"An agency must keep at least one owner."** Make someone else an owner before changing or removing the last one.
- **"Another account already uses that email."** The new sign-in email belongs to another account. Use a different
  address, or ask support.
- **"Your … plan allows … team members (including pending invitations). Ask your platform admin to upgrade."** Cancel
  invitations you don't need or remove people, or ask for a bigger plan.
- **"They're already on this team."** Change their role in the list instead.
- **"Their phone number wasn't linked: another account already signs in with it."** They were added and can sign in by
  email. They can add their own number in **My profile**.
- **"This invitation was sent to a different email address."** The person signed in with another email. They need to
  sign in with the invited address, or you invite the address they use.
- **"This invitation link is no longer valid. Ask for a new one."** Use **Copy new link** or **Resend**.
- **"You can't give a permission you don't have."** or **"You can only give permissions you have"** Ask an agency owner
  to make the change.
- **"Move everyone off this role first."** Pick a replacement role when deleting it.
- **A permission is greyed out with "Only the platform owner can switch this on for your agency".** It's a
  super-admin-only permission. Ask the platform team.
- **"You don't have access" or "You don't have access to this part of the agency."** Their role doesn't include that
  agency section. Add it to the role on **Roles** (under **Agency sections**), or give them another role.
- **Someone can't see the agency pages.** They're set to **Only the accounts I choose**. Switch them to **Every client
  account** if they need the agency pages.
