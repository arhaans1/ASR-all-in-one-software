---
title: Platform owner visits and support access
summary: How the platform owner opens any agency or client account with a logged 4-hour visit, how to end a visit, what agencies see of it, and how support access given by an agency works for the rest of the platform team.
area: admin
position: 30
---

Agencies' data (their client accounts, contacts, conversations, settings) is private to them. The platform team sees
agency names, plans and sizes in the super admin panel, but nothing inside an agency, unless one of two things is open:

- a **platform owner visit**: the platform owner opens an agency or client account themselves, at any time; or
- **support access**: the agency gives a named person on the platform team access for a set time.

Both are time-limited, both are logged under the real person's name, and the agency can see both on its **Support
access** page.

## Who can use it

| | Platform owner | Platform admins and support |
|---|---|---|
| Open a visit without asking the agency | Yes | No |
| Use support access an agency gave them | Yes | Yes |
| End a visit early | Their own visits | Not applicable |

## Open a visit to a whole agency

Any of these works:

- On **All agencies** (`/admin`), click **Open** next to the agency's name.
- On the agency detail page (click the agency's **Client accounts** number), click **Open the agency**.
- Go to the agency (click its name). Without a visit you see "You can't see this agency's data right now". Click **Open
  a visit**.

You go straight to the agency. A yellow bar at the top of its pages reads "You're viewing this agency on a support visit
(logged). It ends on its own; end it early from Super admin."

A whole-agency visit covers the agency's own pages and all of its client accounts.

## Open a visit to one client account

1. On **All agencies**, click the number in the agency's **Client accounts** column. (Or, from the agency's "You can't
   see this agency's data right now" message, click **Open one client account instead**.)
2. Click **Open** next to the client account.

You go straight to that client account. The visit covers that account only, not the agency's own pages or its other
client accounts. If a visit already covers the account, the button reads **Go to account** instead.

## How long a visit lasts

- A visit lasts **4 hours** from when you open it, then ends on its own.
- Opening again (after it ends, or for another place) starts a new, separately logged visit.
- While it's open, the agency appears in your workspace switcher as "Support visit · ends <time>".

## Your open visits

The card at the top of **All agencies**, **Your open visits and support access**, lists everything you can see right
now. Visits have an **Owner visit** badge and show "until <time>". Click a row to go back to that agency or client account.

**End a visit early:** click **End visit** on its row. You see "Visit ended." Ending it early is logged too.

## What you can do during a visit

You can see and work in the agency or client account you opened. Everything you change is recorded in that agency's
[Activity](/help/agency-activity) with you as the person who did it.

Some settings only the platform owner can change, and they live on the agency's own pages, so they need a whole-agency
visit:

- the agency's features (**Plans & features**, the **Platform setting** column), and
- the agency's super-admin-only permissions (**Roles**, the card at the bottom).

See [Super admin and agencies](/help/admin-overview-and-agencies) for both.

A visit doesn't let you "log in as" a team member. That still needs the **Log in as a team member** permission in that
client account (see [Support access](/help/support-access)).

## How a visit is logged and what the agency sees

- **Activity:** opening a visit appears in the agency's Activity as "<you> opened the agency (platform owner visit)" or
  "opened the client account (platform owner visit)". Ending one early is recorded too, and every change during the
  visit carries your name.
- **Support access page:** the agency's owners and admins see each visit with a **Platform owner visit** badge, when it
  was opened, and "Until <time>", "Ended <time>" or "Ended early". They can't revoke a visit.
- **Client account admins** see visits to their own account, but not the agency's support grants.

Visits are recorded with the reason "Platform owner visit".

## Support access (for the rest of the platform team)

Platform admins and support staff can't open visits. They see an agency's data only while the agency has given them
access:

- The agency's owner or an admin with the **Invite and change agency staff** permission gives it on **Support access**
  in the agency menu.
- They pick the person, the whole agency or one client account, and how long: **2 hours**, **1 day**, **3 days**, **1
  week** or **30 days**, with an optional reason.
- They can extend it by a day, restore an expired one for a day, or revoke it at any time (it ends on the person's next
  click).
- While it lasts, the person can see and change what an agency admin could, only where it was given.

Once given, it appears in that person's **Your support access** card on **All agencies**, with the agency name, the client
account or "(whole agency)", "until <time>" and the agency's reason. Click the row to go there.

Without access, a staff member who opens an agency sees "You can't see this agency's data right now" and "Platform
staff see an agency only while it has given them support access. Ask the agency owner to grant it under Support access."

The agency side is explained in [Support access](/help/support-access).

## Visits and support access compared

| | Platform owner visit | Support access |
|---|---|---|
| Who starts it | The platform owner | The agency (owner or admin) |
| For whom | The platform owner | One named person on the platform team |
| Where | A whole agency or one client account | A whole agency or one client account |
| How long | 4 hours | 2 hours to 30 days, can be extended |
| Ended by | Time, or **End visit** | Time, or the agency revoking it |
| Logged | Yes, under the owner's name | Yes, under the person's name |

Deleting an agency ends all its open visits and support access straight away. Deleting a client account ends access given
for it.

## How it connects

- [Super admin and agencies](/help/admin-overview-and-agencies): the agency list, the agency detail page, features and
  super-admin-only permissions.
- [Support access](/help/support-access): what agencies see and how they give access.
- [Agency activity](/help/agency-activity): where visits and every change are recorded.

## Troubleshooting

- **There's no Open button next to an agency.** You're not the platform owner, or a whole-agency visit or support access
  for it is already open (it's in the card at the top; click it there).
- **"You can't see this agency's data right now".** Nothing is open for this agency. The owner can click **Open a
  visit**; other staff need support access from the agency.
- **The visit ended while I was working.** Visits last 4 hours. Open a new one.
- **"That client account isn't in this agency."** The account was moved or deleted. Reload the agency detail page.
- **"You don't have permission to do that."** You're not signed in as the platform owner, or the action needs a
  permission the visit doesn't give (such as "log in as").
