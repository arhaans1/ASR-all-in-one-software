# Duplicate

GHL's "Clone": **Duplicate** makes a copy in the same client account and opens it. Code:
`packages/core/src/duplicates.ts`; the buttons use `DuplicateButton` (`apps/web/src/components/duplicate-button.tsx`).

| Where | What is copied | The copy |
| --- | --- | --- |
| Automations (builder header) | Trigger, steps (with branches), goals | A **draft**, so it doesn't run until turned on. With the "Inbound webhook" trigger it gets its own new URL. |
| Forms (builder header) | Questions, settings (theme, redirect, notifications, confirmation email, scoring, tracking) | Live, with its own link and embed code. Answers fill the same contact fields as the original's. |
| Broadcasts (editor header, and on sent / scheduled ones) | Channel, subject, message or design, WhatsApp template, audience | A **draft** with no recipients, results or schedule: change it and send. |
| Email templates (template editor) | Name, subject, design | A new template. |

- Names: "Welcome (copy)", then "Welcome (copy 2)", … Copying a copy doesn't add a second "(copy)". Names keep
  their length limit.
- The copy is made from what was last **saved**; with unsaved changes the button asks first.
- Nothing that happened to the original comes along: runs and their history, submissions, recipients, opens and
  clicks.
- Access: it's an insert as the signed-in person (row-level security), so it needs the same access as creating one
  (automations: Automations; forms: Funnels & forms; broadcasts: Conversations; templates: Conversations or
  Automations). The original must be one they can see.
- Forms saved in an older shape are copied as stored (the builder reads them the same way), rather than losing
  questions.
