# Email templates

A library of saved email designs (subject and blocks) in each client account. Broadcasts and automation emails can
start from one. Find it under **Broadcasts → Email templates** (`/s/<account>/broadcasts/templates`).

## Using templates

- **Start from a template:** every email designer (a designed broadcast, and an automation's "Send email" step under
  "Design email…") has a **Start from a template** button.
  - It lists the account's saved templates and four starter designs (Welcome, Offer, Newsletter, Event invitation),
    with a preview.
  - **Use this template** replaces the current design. The template's subject is filled in only when the email has
    no subject yet.
- **Save as template:** saves the email you're designing (its design and subject) under a name.
- **The library page** lists saved templates. You can create one (blank, or by customising a starter), edit its name,
  subject and design, or delete it.
- **Templates are copied, not linked.** Changing or deleting a template never changes broadcasts or automation emails
  already made from it.

## Images

- An **Image** block in any email designer has **Upload** and **Library** next to the image address.
  - **Upload** saves a PNG, JPEG, WebP or GIF (up to 10 MB) to the account's media library, folder **Emails**, and puts
    its address in the block.
  - **Library** picks any image already in the media library (generated product boxes and banners included).
  - A public image link from elsewhere still works.
- Library images live in the public `media` bucket, so every inbox can load them, and the address keeps working after
  the email is sent. Archiving an image in the library hides it there; emails already sent still show it.
- Uploads are written with the person's own session (Storage RLS). People with Conversations or Automations in the
  account can upload, alongside Project Studio and Pages & websites (`app.media_can`, migration
  `0205_media_email_senders`; the Emails folder is `0204_media_emails_folder`). The media library shows in their
  sidebar after Broadcasts or Automations when they have neither Project Studio nor Pages & websites.
- Keep images about 1200 px wide and under 1 MB; the email is 600 px wide.

## Who can do what

| | Read and use | Create, edit, delete |
|---|---|---|
| People with Conversations or Automations in the account | ✓ | |
| …who can send broadcasts (`conversations.broadcast`) or edit automations (`automations.edit`) | ✓ | ✓ |

Other people in the account, other agencies and visitors see nothing.

## Database

- **Table `email_templates`** (tenant table):
  - `name` (unique per account), `subject`, `design` (the email-design JSON) and `created_by`;
  - the composite FK to `sub_accounts`;
  - RLS: select with the Conversations or Automations module; insert, update and delete with
    `app.can(…, 'conversations.broadcast')` or `app.can(…, 'automations.edit')`;
  - `audit` and `set_updated_at` triggers;
  - only `name`, `subject` and `design` can be updated.
- **Starter designs** live in code (`STARTER_EMAIL_TEMPLATES` in `@asr/core/email-design`), so they never need a
  migration.
