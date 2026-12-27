---
title: Super admins
summary: Super admins run the whole platform. See who they are, add someone by email (people without an account get an invitation), resend or cancel invitations, and remove a super admin. The platform always keeps at least one.
area: admin
position: 15
---

Super admins run the whole platform: every agency, plans, the support team, revenue and GST, and the platform's
settings. They're listed on **Super admins** (`/admin/super-admins`), linked from the top of **All agencies**.

## Who can use it

Only super admins can open the page. Platform admins and support staff (see [Support inbox](/help/admin-support-inbox))
and everyone else get a "page not found".

## Add a super admin

1. On **Super admins**, type their **Email** and **Phone number** under **Add a super admin** and click **Add**.
   Both are needed.
2. If they already have a team account with that email, they're a super admin straight away ("Added. They're a super
   admin now.").
3. If they don't, they're emailed an invitation, and the link is shown so you can send it yourself too. They create an
   account (or sign in) with that exact email, open the link and click **Accept invitation**. The link works for 7 days.
   The phone number then becomes their WhatsApp sign-in number, unless they already have one.

Add only people you trust completely: a super admin can change everything on the platform, including the super admins.

## Pending invitations

Open invitations are listed under **Pending invitations**, with who sent them and when they expire.

- **Resend**: emails a new link. The old link stops working.
- **Cancel invite**: the link stops working. You can invite them again later.

## Remove a super admin

Click **Remove** on their row and confirm. They lose the super admin panel and the support inbox straight away; their
agency and client account memberships stay as they are. The platform always keeps at least one super admin, so the last
one shows "The last super admin can't be removed" instead of a **Remove** button. You can remove yourself while there's
another super admin.

## Use it from AI apps (MCP)

- `list_super_admins`: the super admins and open invitations.
- `add_super_admin`: add someone by email and phone number (an invitation for people without an account).
- `resend_super_admin_invite`, `cancel_super_admin_invite`: manage open invitations.
- `remove_super_admin`: remove someone (the last one stays).

All are for super admins only. Ask before adding or removing anyone.

## Troubleshooting

- **"Only super admins can change the super admins."** You're platform staff but not a super admin.
- **"They're already a super admin."** Nothing to do.
- **"This phone number is already used for sign-in by another account."** (or it's on another pending invitation) Each
  person needs their own number.
- **"The platform must keep at least one super admin."** Add another super admin before removing this one.
- **"This invitation is for …, but you're signed in as …"** Sign out and sign in (or create an account) with the invited
  email.
- **"Invitation not valid"** The link was used, cancelled or expired. Ask for a new one (**Resend**).
