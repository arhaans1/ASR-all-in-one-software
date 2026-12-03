# Contacts: filters, smart lists and bulk actions

The contacts list (`/s/<account>/contacts`) searches, filters and acts on contacts in bulk. Code:
`packages/core/src/contact-filter.ts` (the filter, browser-safe), `contacts.ts` (`contactWhere`, bulk helpers),
`smart-lists.ts`, and the page in `apps/web/src/app/s/[subAccountId]/contacts/(list)`.

## Filters

**Filters** opens the filter builder. A contact must match every filter that's set:

| Filter | Matches |
| --- | --- |
| Search | name, company (full-text prefix), email or phone (contains) |
| Has all / any / none of these tags | up to 20 tags each |
| Added in the last N days, added from / until | India days (Asia/Kolkata) |
| Source | the contact's source, ignoring case |
| Owner | a person on the account's team, or "No owner" |
| Has email / phone, No email / phone | blank values count as missing |
| Can get marketing email | has an email, not unsubscribed, no bounce or spam complaint |
| Field conditions (up to 10) | first name, last name, email, phone, company, source, or any custom field by key, including the tracking fields (`utm_source`, `utm_campaign`, `fbclid`…): is, is not, contains, is empty, is not empty (ignoring case) |

The filter lives in the address as `f=` (base64url JSON of `ContactFilter`, cleaned of empty parts), so a filtered list
can be bookmarked or shared with a teammate. The old `tag=` dropdown and `q=` search still work alongside it. Export
downloads exactly the contacts the list shows.

## Smart lists

A smart list is a saved filter (`contact_smart_lists`), shown as tabs above the table with a live count. Members are
worked out each time the list opens, so contacts join and leave as their tags, fields and details change.

- Everyone with the Contacts module sees the account's lists; saving, renaming, reordering and deleting needs
  **Edit contacts** (RLS: `app.has_module(…, 'contacts')` to read, `app.can(…, 'contacts.edit')` to write).
- Open a list (`?list=<id>`), change its filters, and the tab shows "edited": **Save filters to this list** replaces
  them, **Save as new list** keeps both. "Clear filters" goes back to the list's own filters.
- Up to 50 lists per account; names are unique per account (ignoring case), 1–80 characters.

## Bulk actions

Tick rows (or the header box for the page) to:

- **Add tag** / **Remove tag**
- **Assign owner**: a person on the account's team, or clear the owner
- **Add to automation**: starts an active automation for each contact at its first step, whatever its trigger.
  Contacts already in a live run of it are skipped. Needs **Edit automations**; goes through
  `app.enroll_contacts_manually()`, which only takes contacts the person can see in that account and logs a
  `workflow_events` row (`enrolled`, detail `manual`) for each.
- **Delete** (admins)

With the whole page ticked, **Select all N matching** applies the action to every contact matching the search and
filters, up to 5,000 at a time (narrow the filters for more). The server works out the contacts again from the filter
when the action runs, through RLS.
