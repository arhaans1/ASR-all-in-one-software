---
title: Agency activity
summary: See who changed what across your agency and every client account, including changes made by the platform team and while someone was logged in as a team member, and filter by person, account or kind of change.
area: activity
position: 170
---

**Activity** in the agency menu (`/agency/<your agency>/activity`) is your agency's audit log. It lists changes made
across the agency and all its client accounts, newest first: who made the change, what they changed, when, and in which
client account. Use it to answer questions like "who deleted this deal?", "who changed this automation?" or "what did
support change in our account?".

## Who can use it

Everyone on your agency team can open **Activity** and sees the whole agency's log. No plan feature is needed.

A client account's own admins see only their account's changes, in that account's **Activity log** (see [Activity
log](/help/activity-log)).

## Read the log

Each entry shows:

- **Who**: the person's name. Changes made by the app itself (for example automations or background jobs) show
  **System**.
- **What**: for example "added contact", "updated deal", "deleted pipeline stage", "updated agency settings", followed by
  the item's name when there is one (a contact's name or email, a deal's title, a pipeline, custom field, custom value or
  team member).
- **Which fields changed**, in brackets, for updates (up to four are listed, for example "(stage, owner)").
- **When**, in India time, and the **client account** it happened in (nothing for agency-level changes).

The log shows 50 entries at a time. Click **Older activity →** at the bottom to see the next 50.

### Changes made while "logged in as" someone

When someone uses **Log in as** to work in a client account as a team member, every change they make is shown with both
names: "<real person> (logged in as <team member>)". See [Support access and log in as](/help/support-access).

### Platform team changes

- When you give the platform's support team access, their changes appear under their own name.
- When the platform owner opens your agency or a client account, the log shows "opened the agency (platform owner
  visit)" or "opened the client account (platform owner visit)", and "ended a platform owner visit…" if they closed it
  early. Changes made during the visit carry their name.

## Filter the log

Use the filters at the top, then click **Filter**:

- **Person**: **Anyone**, or one person who appears in the log.
- **Logged in as by**: **Any real person**, or "<name> (while logged in as someone)" to see only what that person did
  while logged in as someone else.
- **Client account**: **All accounts**, or one client account.
- **Action**: **Any change**, **Added**, **Updated** or **Deleted**.
- **Dates**: **Any time**, a preset such as **Yesterday** or **Last month**, or **Custom dates…** (India time).
- **Only "log in as"**: tick it to see only changes made while someone was logged in as a team member.

Filters can be combined, for example one person's deletions in one client account. The page address keeps your
filters, so you can bookmark it or share it with a colleague.

## How it connects

- [Support access and log in as](/help/support-access): support grants, platform owner visits and "log in as" sessions
  all appear here.
- [Agency team and roles](/help/agency-team-and-roles): invitations, role and permission changes are logged.
- [Client accounts](/help/client-accounts): creating, renaming, pausing and deleting accounts are logged.
- [Activity log](/help/activity-log): the same log inside one client account, for its admins.

## Troubleshooting

- **"No activity yet"** Nothing has been recorded for these filters. Clear the filters (choose **Anyone**, **All
  accounts** and **Any change**, untick **Only "log in as"**) and click **Filter** again.
- **A person isn't in the Person list.** The list only shows people who have made at least one recorded change.
- **An entry says "System".** The change was made by the app itself, not by a signed-in person, for example by an
  automation, a checkout or a scheduled job.
- **I can't find an old change.** Narrow it down with **Client account**, **Action** and **Person**, then use **Older
  activity →** to page back.
