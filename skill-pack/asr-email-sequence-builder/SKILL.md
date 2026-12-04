---
name: "ASR Email Sequence Builder"
description: "Use this when you need to design emails (custom HTML or block designs) and build a full email sequence (trigger, emails, waits) in an ASR CRM client account through the ASR MCP connector, saved as a draft for the person to review."
---

# ASR Email Sequence Builder

Design email templates and build automated email sequences in an ASR CRM client account, end to end, with the ASR MCP
connector (`https://<app domain>/api/mcp`). Works from Claude, Grok Bot or any MCP client.

## Before you start

1. `list_workspaces` → pick the client account (`sub_account_id`). Pass it to every tool below.
2. Know what starts the sequence. Look up ids you need: `list_forms`, `list_products`, `list_calendars`,
   `list_webinars`, or ask for the tag.
3. `list_email_templates` → reuse a saved design where it fits.

You need an admin level with the **Automations** module in that account; templates also need permission to send
broadcasts or edit automations. If a tool says you're not allowed, tell the person who can grant it (their agency).

## 1. Design the emails

Create one template per email with `create_email_template` (`name`, `subject`, and either `html` or `blocks`).

**Custom HTML rules** (anything else is removed when saved):
- Tables for layout, 600 px wide, inline `style` attributes. A `<style>` block in the head is fine for media queries.
- No scripts, forms, iframes, SVG or event handlers. Links: `https://`, `mailto:`, `tel:` only. Images: `https://`
  addresses only (use the account's media library or a public image URL).
- Don't add an unsubscribe link or postal address: the CRM adds the footer when it sends.
- Use `preheader` for the inbox preview text.
- Max 100 KB.

**Merge tags** (filled per contact at send time, values HTML-escaped):
`{{contact.first_name | there}}` (with a fallback), `{{contact.last_name}}`, `{{contact.email}}`, `{{contact.phone}}`,
`{{location.name}}` (the business), `{{custom_values.<key>}}`, `{{trigger_link.<slug>}}` (a tracked link).

**Blocks** instead of HTML: `{ brandColor, background, preheader, blocks: [...] }` with heading, text (supports
`**bold**`, `*italic*`, `[label](https://…)`), button, image, divider and spacer blocks.

Check with `get_email_template`; change with `update_email_template` (only what you pass changes).

## 2. Build the sequence

One call to `create_email_sequence`:

```json
{
  "sub_account_id": "…",
  "name": "New lead welcome",
  "trigger": { "type": "form_submitted", "formIds": ["<form id>"] },
  "steps": [
    { "type": "send_email", "template_id": "<welcome template id>" },
    { "type": "wait", "amount": 1, "unit": "days" },
    { "type": "send_email", "subject": "Your free guide, {{contact.first_name | there}}", "html": "<table…>…</table>" },
    { "type": "wait", "amount": 2, "unit": "days" },
    { "type": "send_email", "subject": "Quick question", "text": "Hi {{contact.first_name | there}}, …" }
  ],
  "exit_on": [{ "type": "order_paid" }]
}
```

- Triggers: `form_submitted` (`formIds`), `tag_added` (`tag`), `contact_created`, `order_paid` (`productIds`),
  `appointment_booked` (`calendarIds`), `webinar_registered` (`webinarIds`), and the others `get_workflow` lists.
  Empty id lists mean "any".
- `send_email` takes `template_id` (copies its design; its subject unless you pass one), `html`, or `text`.
- `wait`: `amount` + `unit` (`minutes`, `hours`, `days`).
- Other steps (tags, WhatsApp, if/else…) pass through in the shape `get_workflow` shows (`step_types` lists them).

It's saved as a **draft**. To change it later use `update_email_sequence` (steps replace all existing steps; read it
first with `get_workflow`).

## 3. Hand over

- Share the `url` from the reply so the person can review the emails in the app.
- Turn it on with `set_workflow_status` (`active`) **only after the person says so**.
- Never send test emails to real contacts or turn on a sequence without their OK.
