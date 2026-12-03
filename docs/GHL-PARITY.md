# GoHighLevel parity notes

Sources: HighLevel help centre ("Creating and managing custom fields", "Custom fields for
opportunities", "How to use Custom Values", "Merge fields & fallback values", "Conditional logic
in forms/surveys", "Quick add custom fields in forms") and the HighLevel API reference, read
30 Nov 2026.

## Custom fields

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Text | Single line, multi-line, text-box list, rich text | Single line, multi-line |
| Contact info | Email, phone, URL | Email, phone, URL |
| Numbers | Number, monetary | Number, money (₹) |
| Choices | Dropdown (single/multi), radio, checkbox group | Dropdown (one/many), radio, yes/no |
| Dates | Date, time, date-time | Date |
| Files | File upload, signature | Later (Phase 2, with forms and storage) |
| Other | User picker | Later |
| Records | Contacts, opportunities, companies, custom objects | Contacts, deals |
| Organisation | Folders (groups), placeholder, description, unique key | Groups (create, rename, reorder, delete, bulk move, drag to reorder fields), placeholder, stable key (merge tag) |
| On the contact | Sections per folder | "Contact details" card, then one collapsible section per group (remembered per person), "Hide empty fields" and a search box |
| System fields | Attribution fields | "Qualifying details" and "Tracking details" groups in every account; read-only system fields (tracking fills them) |
| Bulk import | CSV with mapping | CSV with auto-mapping, duplicate handling, problem report |

## Custom values and merge fields

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Account-wide reusable values | Yes, with folders | Yes, with folders |
| Merge syntax | `{{custom_values.key}}`, `{{contact.first_name}}`, `{{location.name}}`… | Same syntax |
| Fallbacks | Yes (email) | Yes, everywhere: `{{contact.first_name \| there}}` |
| Where used | SMS, email, workflows, funnels, social | Message preview now; messages/automations in Phase 3; pages in Phase 2 |
| Trigger links | Yes | Later (Phase 3) |

## Forms (Phase 2)

GoHighLevel forms combine standard fields, any contact custom field, and quick-add elements
(captcha, T&C, HTML, image, payment, rating, file upload, signature) with conditional logic
(show/hide, redirect, custom message, disqualify, survey jump-to). Our forms will be generated
by the AI page builder (no drag-and-drop) from the same custom field types, so every field type
above will be usable in forms; conditional logic and file/signature fields come with that work.

**Status (forms v1, done):** standard contact fields, any contact custom field, short/long answer,
dropdown, single/multiple choice, date, number, consent checkbox, hidden fields from link
parameters (UTM), text blocks; show-if conditions; tags; custom thank-you message or redirect;
hosted link, iframe embed and page section. Still to do: file upload, signature, multi-step
surveys with jump-to logic, email notifications. (Disqualify rules are done: tag, alternate
message/redirect, optional booking block.)
