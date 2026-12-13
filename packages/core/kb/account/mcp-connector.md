---
title: Connect AI apps (MCP connector)
summary: Connect ChatGPT, Claude, Grok or any other AI app that supports MCP to your account so it can read and change what you can, as you: contacts, pages, automations, docs and more.
area: mcp
position: 340
---

The MCP connector lets any AI assistant that supports MCP (ChatGPT, Claude, Grok and others) work inside the app for you. Once connected, you
can ask things like "Build a landing page for our teeth whitening offer using our brand kit", "Find contacts tagged
webinar and add a note", or "Write this strategy into a doc", and the assistant does it directly in your client
accounts.

MCP (Model Context Protocol) is the open standard these AI apps use to connect to other software. There are two ways
to connect:

- **Sign in (recommended)**: add the connector URL to your AI app and sign in when it asks. The app works as you, in
  every client account you can open, with every feature your role allows.
- **Access key (older option)**: a private link tied to one client account that can only work on pages.

## Who can use it

- **Sign in**: anyone with a login. The AI app can only do what your own role and permissions allow, in the accounts
  you can open. Nothing beyond your own access. Super admins reach everything on the platform.
- **Access keys**: created by account admins (and agency people) from **Settings → AI**.
- AI usage is billed by your AI provider to you (for example your ChatGPT, Claude or Grok plan). Features that run AI inside
  this app (such as Project Studio generators) still use the account's or agency's own AI keys.

## Connect with sign-in (recommended)

1. Click your name at the bottom of the sidebar, choose **My profile**, then **Connected AI apps**.
2. Under **Connect an AI app**, copy the **Connector URL (MCP)**. It ends in `/api/mcp`.
3. Add it to your AI app:
   - **Claude**: Settings → Connectors → Add custom connector → paste the URL → Connect.
   - **ChatGPT**: Settings → Apps & Connectors → Advanced → Developer mode → Create → paste the URL, authentication
     OAuth.
   - **Grok**: add a custom connector (remote MCP) with the URL.
   - Other MCP apps: add a remote MCP server with the URL.
4. The AI app opens a **Connect an AI app** page here. Sign in if asked. It shows "<App> wants to connect" and what it
   will be able to do as you: read and change what you can in your agencies and client accounts (contacts, deals,
   calendars, conversations, automations, pages, forms, courses, webinars, payments and settings), and only what your
   role allows.
5. Click **Allow** (or **Deny**). Approve only apps you trust.

The connection stays signed in and renews itself. If it is ever refused, the AI app asks you to sign in again.

### See and disconnect apps

**Connected AI apps** lists every app you allowed, with when it was connected and last used. Click **Disconnect** to
remove one at once. Disconnecting only affects you; teammates manage their own connections.

## Connect with an access key (older option)

Use this only for an app that can't sign in. An access key works in one client account and only on pages.

1. Go to **Settings → AI** (**Manage** › **Settings**, **AI** tab).
2. In **Connected AI apps (MCP)**, open **Advanced: connection links** and click **New connection**.
3. Enter a **Name** (for example "Priya's ChatGPT") and click **Create link**.
4. Copy the link now ("Connection link created. Copy it now: it won't be shown again."). Anyone with the link can edit
   pages in this client account, so keep it secret.
5. Add it to your AI app:
   - **Claude**: Settings → Connectors → Add custom connector, paste the link.
   - **ChatGPT**: Settings → Connectors (developer mode) → Create, paste the link, no authentication.
   - **Grok and other MCP apps**: add a remote MCP server with the link. Apps that take a header can use the address
     `/api/mcp` with `Authorization: Bearer <key>`.

The list shows each key's name, who created it, and when it was last used. Click **Revoke** to turn a key off.

An access key can only use these tools: `list_workspaces`, `get_workspace`, `get_brand_kit`, `list_section_types`,
`list_pages`, `get_page`, `create_page`, `update_page`, `update_section`, `publish_page`, `list_forms` and
`list_calendars`.

## What a connected AI app can do

With sign-in, the AI app sees the same features you do. Each tool checks the same module and permission as the app's
own screens, and every change is recorded in the account's activity log with you as the person who made it. The main
groups:

- **Workspaces**: list the agencies and client accounts you can use (`list_workspaces`, always called first), and for
  agency people, create, update, delete and restore client accounts.
- **Contacts and CRM**: search, create and update contacts, tags, notes, calls, Do not disturb, companies, custom fields
  and custom objects.
- **Opportunities**: pipelines and stages, deals.
- **Conversations**: list and read conversations, send messages, snippets, assignment, AI replies settings, WhatsApp
  templates.
- **Calendars**: create and update calendars, list and book appointments, set appointment status.
- **Pages, funnels and websites**: brand kit, pages and sections, whole HTML pages, SEO, pop-ups, funnels from
  templates, publishing, domains, redirects, split tests, tracking and Meta datasets.
- **Forms**, **automations** (create, update, test, turn on or off, versions), **email templates** and **broadcasts**.
- **Payments**: products, coupons, checkout, orders, subscriptions, refunds, tax invoices and the payment gateway.
- **Documents and invoices**: proposals, contracts, invoices, templates and recurring invoices.
- **Courses, communities and webinars**.
- **Reputation**, **Meta Ads**, **Goals** and **Reports**.
- **Library**, **media uploads** and **Docs**.
- **Projects and onboarding**, the agency team board and team chat, and **Project Studio** generators.

Each help article has a "Use it from AI apps (MCP)" section listing that feature's tools, for example
[Reputation](/help/reputation), [Meta Ads](/help/meta-ads), [Library](/help/library), [Docs](/help/docs) and
[Project Studio](/help/project-studio).

The connector tells the AI app to read before changing anything and to ask you before sending messages, publishing
pages, deleting things or turning automations on. Tools that spend money or reach customers (for example activating an
ad campaign) are marked so the AI app asks first. Still, check what you ask it to do.

## Tips for good results

- Name the client account you mean ("in the Dr Mehta account"). The AI app lists your accounts first.
- For pages, keep your brand kit filled in: the AI app is told to use only facts from the brand kit or from you.
- Ask it to show you a draft first; pages are created as drafts until published.
- Many "create" tools return the existing item instead of making a duplicate, so it's safe to ask again after an
  interruption.

## Security

- With sign-in, the app gets a short-lived access token that renews in the background. It never sees your password.
- The AI app can never do more than you can. If your role changes or you lose access to an account, the AI app loses it
  too.
- Secrets such as payment keys, Conversions API tokens and shared logins are never returned to the AI app.
- Disconnect apps you no longer use from **Connected AI apps**, and revoke unused access keys.

## Troubleshooting

- **"The token is invalid or expired. Sign in again."** or **"Sign in required."** Reconnect the app from its connector
  settings and sign in again. For an access key, the key was revoked: create a new one.
- **"This connection request isn't valid"** / **"The app isn't registered, or it asked to return to an address it didn't
  register."** Remove the connector in your AI app and add it again with the URL from **Connected AI apps**.
- **"Pass sub_account_id (call list_workspaces to see the client accounts you can use)."** Tell the AI app which client
  account to work in.
- **"You don't have access to that client account."** You can't open that account yourself. Ask your agency.
- **"This access key only works in its own client account."** Use sign-in to work across accounts.
- **"<Module> isn't turned on for you in this client account."** or **"<Module> isn't included in this client account's
  plan."** You need that module (ask an admin) or a plan that includes it (ask your agency).
- **"Only admins can create AI app connections."** Ask an account admin to create the access key, or use sign-in.
- **The AI app can only edit pages.** It is connected with an access key. Remove it and connect with sign-in instead.
