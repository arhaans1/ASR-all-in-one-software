---
title: Super admin and agencies
summary: The super admin panel lists every agency on the platform. Create agencies with their owners, change an agency's plan, name and branding, delete and restore agencies, and (as the platform owner) set an agency's features and super-admin-only permissions.
area: admin
position: 10
---

The super admin panel is where the ASR Media Pro team runs the platform. It opens at `/admin` and is titled **All
agencies**. You get there from **Super admin** in the sidebar (on pages outside an agency or client account) or in the
user menu at the bottom of the sidebar. People on the platform team land here when they sign in.

From this page you can see every agency, create new ones, change their plan and branding, and delete or restore them.
The platform owner also gets links to **Platform revenue** and **GST invoices**, and can open any agency or client
account (see [Platform owner visits](/help/admin-owner-visits)).

## Who can use it

Only people on the platform team (the platform owner, platform admins and platform support) can open `/admin`. Anyone
else gets a "page not found".

| What | Who on the platform team |
|---|---|
| See all agencies, search, **New agency**, change plan, **Edit**, **Delete**, **Restore**, **Send test email** | Everyone on the platform team |
| **Open** an agency or client account, the agency detail page (client accounts list) | Platform owner only |
| **Platform revenue** and **GST invoices** | Platform owner only |
| An agency's features (Plans & features) and super-admin-only permissions (Roles) | Platform owner only, during a visit |

Seeing an agency in this list is not the same as seeing its data. Agency names, plans and sizes are always visible here,
but contacts, conversations and everything else inside an agency stay hidden from platform staff unless the agency has
given them support access, or the platform owner has opened a visit.

## What the page shows

**Your support access / Your open visits and support access.** A card at the top lists every place you can currently
see: support access an agency gave you (agency name, and the client account name or "(whole agency)") and, for the
platform owner, open visits with an **Owner visit** badge. Each row shows "until <time>" and, for a support grant, the
reason the agency gave. Click a row to go straight to that agency or client account. Owner visits have an **End visit**
button. With nothing open you see "No agency has given you access right now." (or "No open visits right now." for the
owner).

**Totals.** Three tiles: **Agencies**, **Client accounts** (across all agencies) and **Agency members**. Deleted
agencies aren't counted.

**The agency list.** One row per agency, sorted by name, with these columns:

- **Agency**: the name (click to go to the agency) and its URL name below it. The platform owner also sees an **Open**
  button here when no whole-agency visit or grant is open for it.
- **Plan**: a dropdown with the agency's plan. Changing it saves straight away (see "Change an agency's plan").
- **Client accounts**: how many active client accounts it has. For the platform owner the number is a link to the
  agency detail page.
- **Team**: how many people are on the agency's team. **Owner not joined yet** means nobody is on the team yet
  (an older invitation still waiting).
- **Emails this month**: built-in emails (sent through the platform's own email service) this calendar month, against the
  plan's allowance, for example "1,240 / 25,000". It turns red once the allowance is reached. Unlimited plans show ∞.
  Emails a client sends through their own mail server don't count.
- **Created**: the date the agency was created.
- **Edit** and **Delete** buttons.

**Search.** Type in **Search agencies by name or address** and click **Search**. It matches the agency name or its URL
name. You see "<n> of <total>", or "No agencies match "<words>"." Click **Clear** to show all again.

## Create an agency with its owner

1. Click **New agency**.
2. Fill in **Agency name** (at least 2 characters).
3. Optionally fill in **URL name**: 3 to 48 lowercase letters, numbers or dashes, starting and ending with a letter or
   number. Leave it empty and one is made from the agency name. If that's taken, a number is added (for example
   `sunrise-agency-2`).
4. Fill in **Owner's email** and **Owner's phone** (both needed), and **Owner's name** if you like. A new
   owner can sign in with a WhatsApp code sent to that phone.
5. Click **Create agency**.

The agency is created without you joining it, and its owner is on it straight away, with nothing to accept. They get an
email from the platform about signing in. A new agency starts on the **Free** plan.

If the owner's account couldn't be made just then, the dialog stays open with an invitation link (7 days) to send them.

## People who never accepted an invitation

**Pending invitations** at the top of the page shows when people invited to an agency or client account haven't accepted
yet. Click it, then **Put them on their teams**: their accounts are made and they join with the role they were invited with.
Nobody is emailed, and you can run it again safely. Tick the box to include people whose link is past its 7 days. Cancelled
invitations and super admin invitations are left alone.

Agencies can also set themselves up from the welcome page after signing up; they appear in this list the same way.

## Change an agency's plan

Pick a plan in the agency's **Plan** dropdown. It saves at once and shows "Plan updated for <name>." The new limits apply
straight away. This changes the plan directly in the app, without a checkout.

The plans and their limits:

| Plan | Client accounts | Team members | Contacts | Emails / month | WhatsApp / month | SMS / month | AI requests / month |
|---|---|---|---|---|---|---|---|
| Free | 1 | 3 | 1,000 | 1,000 | 0 | 0 | 200 |
| Starter | 5 | 15 | 25,000 | 25,000 | 2,000 | 2,000 | 2,000 |
| Pro | 25 | 75 | 250,000 | 250,000 | 20,000 | 20,000 | 20,000 |
| Unlimited | no limit | no limit | no limit | no limit | no limit | no limit | no limit |

Team members include pending invitations. Contacts are counted across all of the agency's client accounts. Monthly
limits reset on the 1st of each month. When an agency hits a limit, its people see a message such as "Your Starter plan
allows 5 client accounts. Ask your platform admin to upgrade."

Agencies can also change plan themselves with a paid checkout on **Plan & usage** (see
[Plan and usage](/help/plan-and-usage)).

## Edit an agency's name and branding

1. Click **Edit** on the agency's row.
2. Change **Agency name** (2 to 100 characters).
3. Optionally set **Logo URL** (must start with `https://`) and the brand colour (a hex colour such as `#2563eb`).
4. Click **Save**. You see "Agency saved."

The URL name never changes. The logo and colour are what the agency's team sees in the app; agencies usually set their
own white-label branding on their settings page (see [Agency settings and white label](/help/agency-settings-and-white-label)).

## Delete an agency

1. Click **Delete** on the agency's row.
2. Read the warning, then type the agency's name exactly.
3. Click **Delete agency**. You see "Agency deleted. You can restore it for 7 days."

What happens straight away:

- Its people can't sign in to it.
- Its client accounts are hidden, their pages and forms stop working and nothing more is sent from them.
- Any support access and open visits for it end.

Deleting doesn't cancel the agency's plan billing: cancel its subscription separately (the dialog reminds you).

The agency moves to **Deleted agencies** at the bottom of the page, showing when it was deleted and the date it will be
"removed for good". After 7 days it's deleted permanently with everything in it, and can't be brought back.

## Restore a deleted agency

1. Scroll to **Deleted agencies**.
2. Click **Restore** next to the agency, then **Restore** in the dialog.

You see "Agency restored." Its people can sign in again and its client accounts come back. Client accounts that the
agency deleted on its own before stay deleted (the agency can restore those itself within their own 7 days).

## Check platform email

**Send test email** checks the email the platform sends itself (invitations and similar). Click it and confirm with
**Send test email**. A test message goes to your own address through Resend. You see "Sent to <your email>. Check your
inbox (and spam)." If it fails, see Troubleshooting.

## The agency detail page (platform owner)

Click the number in an agency's **Client accounts** column to open `/admin/agencies/<agency>`. It shows the agency name,
how many client accounts and team members it has, and a table of its client accounts with **Kind** ("Client" or
**Agency's own** for the agency's internal workspace) and **Created**.

- **Open the agency** starts a visit to the whole agency and takes you there.
- **Open** next to a client account starts a visit to just that account and takes you there.
- **Go to account** appears instead when a visit already covers that account.
- **All agencies** takes you back.

An agency with no client accounts shows "No client accounts yet". Visits are explained in
[Platform owner visits](/help/admin-owner-visits).

## Agency features and super-admin-only permissions (platform owner)

Two per-agency settings can only be changed by the platform owner. Both live on the agency's own pages, so open a visit to
the agency first.

**Features** (Agency menu → **Plans & features**). The card **Your agency's plan** lists every feature with the
agency's current state. As the platform owner you get an extra **Platform setting** column with a dropdown per feature:

- **Plan default (<state>)**: follow the agency's platform plan.
- **On**: the feature works.
- **Locked**: shown in the menu with an upgrade prompt; the page explains it isn't in the plan.
- **Hidden**: gone from menus and pages.

Your choice overrides the plan for that agency. The agency can never give its client accounts more than this: options
above it are disabled in its client plans. See [Plans and features](/help/plans-and-features).

**Super-admin-only permissions** (Agency menu → **Roles**, card at the bottom). These permissions are off for everyone
in the agency until you tick them on. Once on, the agency's owner and admin roles carry them, and the agency can give them
to other people one at a time or put them in custom roles. The list includes: clients generating with AI and editing copy
in Project Studio, **Log in as a team member**, custom domains, unofficial WhatsApp (QR), agency
MCP/API write tokens, moving a client account to another agency, and exporting or permanently deleting data. The agency
sees each as **On** or **Off**. See [Agency team and roles](/help/agency-team-and-roles).

## How it connects

- [Platform owner visits](/help/admin-owner-visits): opening agencies and client accounts, and how support access differs.
- [Platform revenue and GST invoices](/help/admin-revenue-and-gst): what agencies pay ASR.
- [Support access](/help/support-access): the agency side of support grants and visits.
- [Plan and usage](/help/plan-and-usage): what the agency sees of its plan, usage and invoices.
- [Help articles](/help/admin-help-articles): managing the help center.

## Use it from AI apps (MCP)

- `list_all_agencies`: super admin only, every agency on the platform with its plan, client accounts, team size and
  whether it's deleted.
- `get_platform_agency`: one agency with its plan and limits, branding, emails this month and (for the owner) its client
  accounts.
- `create_agency`: create an agency (with its owner's email and phone) with the owner on it at once.
- `set_agency_plan`, `admin_update_agency`: change its plan, or its name, logo and brand colour.
- `delete_agency`, `restore_agency`: delete (type its exact name) and bring back within 7 days.
- `list_owner_visits`, `open_agency_as_owner`, `close_owner_visit`: the owner's 4-hour visits.
- `get_platform_gst`, `save_platform_gst`, `list_agency_invoices`: ASR's GST details and invoices to agencies (owner).
- `get_platform_revenue`: platform revenue (owner).
- `get_platform_email_usage`: built-in emails per agency in a month.
- `send_platform_test_email`: a platform email test to yourself.

## Troubleshooting

- **"That agency URL name is taken. Try another."** The URL name you typed is in use. Pick another, or leave it empty.
- **"Use 3–48 lowercase letters, numbers or dashes"** The URL name has other characters, or starts or ends with a dash.
- **"Agency name is too short"** Use at least 2 characters.
- **"Type the agency's name exactly to confirm."** The name you typed doesn't match. Copy it from the dialog title.
- **"It was deleted 7 days ago and can no longer be restored."** The restore window has passed.
- **"This agency is already deleted." / "This agency isn't deleted."** Someone else changed it; reload the page.
- **"The logo must be an https:// link."** / **"The brand colour must look like #2563eb."** Fix the field and save again.
- **"Only the platform admin can change plans."** You're not on the platform team, or your session changed. Sign in again.
- **Send test email says platform email isn't set up.** The platform's Resend key hasn't been added to the hosting
  settings, or the app wasn't redeployed after adding it. Ask whoever manages the deployment.
- **"Your account has no email address."** The test goes to your own sign-in email; your account has none.
- **I can't see Open, Platform revenue or GST invoices.** Those are for the platform owner only.
- **Clicking an agency shows "You can't see this agency's data right now".** You have no support access or visit for
  it. The platform owner can click **Open a visit**; other staff need the agency to give them support access.
