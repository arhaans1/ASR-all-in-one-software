# Duplicate

GHL's "Clone": **Duplicate** makes a copy in the same client account and opens it. Code:
`packages/core/src/duplicates.ts`; the buttons use `DuplicateButton` (`apps/web/src/components/duplicate-button.tsx`).

| Where | What is copied | The copy |
| --- | --- | --- |
| Automations (builder header) | Trigger, steps (with branches), goals | A **draft**, so it doesn't run until turned on. With the "Inbound webhook" trigger it gets its own new URL. |
| Forms (builder header) | Questions, settings (theme, redirect, notifications, confirmation email, scoring, tracking) | Live, with its own link and embed code. Answers fill the same contact fields as the original's. |
| Broadcasts (editor header, and on sent / scheduled ones) | Channel, subject, message or design, WhatsApp template, audience | A **draft** with no recipients, results or schedule: change it and send. |
| Email templates (template editor) | Name, subject, design | A new template. |
| Courses (course page header) | Description, cover, settings (certificate, comments, lessons in order, level unlock, lessons with a video), modules with their drip, lessons (video, notes, attachments, quiz, assignment, free preview), a bundle's courses | A **draft**, so students don't see it until it's published. Students, progress, comments and certificates stay with the original, and so do products and automations that point at it. |
| Products (Payments, on each product) | Price, billing (subscription, instalments, trial), course / community access, tags, thank-you message or redirect, order bump, upsell and downsell, GST, sales role, stock limit | Listed with the others (active). Its Razorpay plan is made afresh when it's first sold; its stock starts unsold. Orders, subscriptions and coupons stay with the original. |
| Pages (page editor → More) | Everything on the page as last saved (sections or HTML, SEO, theme, pixel); its tracking code only if the person may add custom code | A **draft** at its own address (`<address>-copy`, then `-copy-2`, …), so visitors don't see it until it's published. Visits, form answers, its A/B test and old addresses stay with the original. |
| Funnels (funnel page header) | Type, settings and tracking, every step in order, and everything the funnel made: pages, forms, automations, pipeline (same stages) and linked webinar (same room, video and interactions) | A **draft** funnel. Its pages are drafts at addresses based on the new name (`free-guide` → `free-guide-copy`, `free-guide-copy-thank-you`), its forms paused and its automations drafts, all named after it; every id and link to the original's pages is swapped to the copies (page sections, popups, form redirects, automation triggers and messages). The checklist starts again. Contacts, deals, submissions, stats and A/B tests stay with the original. |

- Names: "Welcome (copy)", then "Welcome (copy 2)", … Copying a copy doesn't add a second "(copy)". Names keep
  their length limit.
- The copy is made from what was last **saved**; with unsaved changes the button asks first.
- Nothing that happened to the original comes along: runs and their history, submissions, recipients, opens and
  clicks.
- Access: it's an insert as the signed-in person (row-level security), so it needs the same access as creating one
  (automations: Automations; forms: Funnels & forms; broadcasts: Conversations; templates: Conversations or
  Automations; courses: Courses; products: Payments; pages: Funnels & forms). The original must be one they can see.
- Forms saved in an older shape are copied as stored (the builder reads them the same way), rather than losing
  questions.
