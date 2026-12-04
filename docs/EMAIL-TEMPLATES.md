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
