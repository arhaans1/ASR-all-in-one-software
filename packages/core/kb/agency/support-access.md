---
title: Support access and log in as
summary: Give the platform's support team time-limited access to your agency or one client account, see platform owner visits, and use "Log in as" to see the app exactly as a team member does.
area: support
position: 70
---

The platform team that runs the app can't see your agency's data unless you let them. When you ask for help with
something in your agency or a client account, you give the person helping you access on **Support access** in the
agency menu (`/agency/<your agency>/support`). You choose who, where (the whole agency or one client account) and for how
long, and you can extend or revoke it at any time.

This page also lists **platform owner visits** and is where "log in as" fits in, both explained below.

## Who can use it

You need the **Invite and change agency staff** permission (agency owners and admins by default). Without it the page
isn't available.

## Give support access

1. Go to **Support access** and click **Give access**.
2. In **Who**, pick the person from the platform team. The list shows each person's role.
3. In **Where**, pick **The whole agency** or **Only <client account>**.
4. In **For**, pick how long: **2 hours**, **1 day**, **3 days**, **1 week** or **30 days**.
5. Optionally add a **Reason**, for example "Fixing the webinar automation" (up to 500 characters).
6. Click **Give access**.

While it lasts, that person can see and change what an agency admin could, but only where you allowed and only until
it ends. Everything they change is recorded in [Activity](/help/agency-activity) under their name.

## Manage access you've given

Each grant is listed with the person, where it applies ("the whole agency" or the account's name), a status badge
(**active**, **expired** or **revoked**), when it ends or ended, who gave it and the reason.

- **Extend a day:** adds 24 hours to an active grant.
- **Restore for a day:** gives an expired grant another 24 hours from now.
- **Revoke:** ends an active grant. It takes effect on their next click.

A revoked grant can't be extended; give access again instead.

Deleting a client account also revokes any access given for it.

## Platform owner visits

The platform owner (the person who runs the platform) can open any agency or client account at any time to run the
platform, without a grant. Each time they do:

- a visit is opened that lasts 4 hours (opening again starts a new visit);
- it appears on **Support access** with a **Platform owner visit** badge, when it was opened, and when it ends or ended
  ("Ended early" if they closed it before then);
- its start is recorded in [Activity](/help/agency-activity) with the owner as the person who did it, and every change
  they make during the visit carries their name.

You can't revoke a platform owner visit from this page. A client account's own admins can see visits to their account,
but not your agency's grants.

Other platform staff always need a grant from you. Without one, they see a message that they can't see your agency's
data and should ask you for support access.

## Log in as a team member

"Log in as" lets you see a client account exactly as one of its team members does, which is useful for checking what
they can and can't see, or fixing something from their view.

**Who can use it:** people with the **Log in as a team member** permission in that account. It's a super-admin-only
permission: the platform owner has to switch it on for your agency first (you can see whether it's on at the bottom of
the **Roles** page). Once it's on, agency owners and admins have it. Agency managers don't, unless you give it to them.

**Start it:**

1. Open the client account and go to its **Team** page.
2. Click **Log in as** next to the person.

You land in the account as them. A bar at the top of every page reads "You are viewing as <name>. You can do only what
they can, and every change is logged under your name too."

**Rules:**

- You can only log in as someone on that account's team who ranks below your role.
- A session lasts one hour, and you can have one at a time. It also ends if your permission is removed.
- You can do exactly what they can, nothing more.
- Every change is recorded with both names. In [Activity](/help/agency-activity) it shows as "<you> (logged in as
  <them>)", and you can filter to "log in as" changes only.

**End it:** click **Exit** in the bar. You go back to the account's **Team** page.

## How it connects

- [Agency team and roles](/help/agency-team-and-roles): who can give access, and the super-admin-only permissions.
- [Agency activity](/help/agency-activity): every grant, visit and "log in as" change, with the real person.
- [Account team](/help/account-team): the client account's Team page, where "Log in as" lives.

## Use it from AI apps (MCP)

- `list_support_access`: the grants and owner visits (active, expired or revoked) and the ASR staff you can give access to.
- `grant_support_access`: give someone on ASR's support team access to the agency, or one client account, for a number
  of hours.
- `extend_support_access`, `revoke_support_access`: more time, or end it now.

## Troubleshooting

- **The Give access button is greyed out.** There's nobody on the platform team to pick yet.
- **"Pick someone from the platform team."** The person you picked isn't on the platform team any more.
- **"Pick one of your client accounts."** The account isn't in your agency (or was deleted).
- **"Access lasts 1 hour to 30 days."** Pick one of the listed durations.
- **"That access was revoked; grant it again."** Revoked grants can't be extended. Click **Give access** to make a new one.
- **I don't see Log in as on the Team page.** The permission isn't switched on for your agency, or your role doesn't
  include it. Check the bottom of the **Roles** page.
- **"You can only log in as someone below your role."** Pick someone with a lower role, such as a team member.
- **"They're not on this account's team."** Only people on that client account's team can be picked.
- **"That "log in as" session has ended."** The hour is up or your permission changed. Start it again if needed.
