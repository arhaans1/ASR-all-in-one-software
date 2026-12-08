---
title: Help articles
summary: Manage the app's help center from the super admin panel. Search every article, write and edit articles in Markdown, publish or keep them as drafts, delete them, and bring in the built-in articles that ship with the app.
area: admin
position: 40
---

The help center is the set of how-to articles people read inside the app: client accounts see articles for client
accounts, agencies see articles for agencies and client accounts, and the platform team sees everything, including the
super admin articles (like this one). You manage all of them on **Help articles** (`/admin/help`), in the sidebar of the
super admin panel.

Some articles are **built in**: they ship with the app and are kept up to date with **Update built-in articles**. You
can also write your own, or change a built-in one; your changes are kept.

## Who can use it

Everyone on the platform team (the platform owner, platform admins and platform support) can read, write, edit, publish
and delete help articles. Anyone else who opens these pages gets "page not found". Agencies and client accounts read the
published articles in their own **Help** section but can't change them.

What each person can read:

| Article | Who can read it |
|---|---|
| Published, for **Client accounts** | Everyone signed in |
| Published, for **Agencies** | Everyone signed in (shown in the agency's Help) |
| For **Super admin** | Platform team only, even when published |
| Drafts (not published) | Platform team only |

## Find an article

The page is titled **Help** ("Guides for every part of the app. Search, or browse by topic.").

- **Browse:** without a search, articles are grouped under **Client accounts**, **Agencies** and **Super admin**. Each
  card shows the topic (area), the title, a **Draft** badge if it isn't published, and the summary. Within a group,
  articles are in order of their **Order** number, then title.
- **Search:** type in **Search help, e.g. import contacts** and press Enter. Results are ranked by how well they match
  (title first, then summary, then the article), with the matching words highlighted and who the article is for. The last
  word you type also matches the start of words, so "autom" finds automations. With nothing found you see "No articles
  match".

Click an article to read it (`/admin/help/a/<address>`). From there, **Edit** opens the editor and **← Help** goes back.
The bottom of each article shows when it was last updated.

## Write a new article

1. Click **New article**.
2. Fill in the fields (see "Article fields" below).
3. Leave **Published (people can read it)** unticked to save a draft, or tick it to publish straight away.
4. Click **Create article**.

You land on the article's edit page. Drafts are visible to the platform team only until you publish them.

## Article fields

- **Title** (required, up to 200 characters).
- **Address** (required, up to 80 characters): lowercase letters, numbers and single dashes, for example
  `import-contacts`. The article opens at `/help/<address>`, and other articles link to it with that address. Each
  address can be used once.
- **Summary** (up to 500 characters): one or two sentences shown in lists and search results, and under the title.
- **For**: who it's for, **Client accounts**, **Agencies** or **Super admin**. New articles default to Client accounts.
- **Area** (up to 40 characters, lowercase letters and underscores): the topic shown on the card, for example
  `contacts` shows as "Contacts". Default `general`, shown as "Getting started". Use the same area as related articles,
  for example a module key such as `automations` or `payments`.
- **Order** (0 to 100,000, default 1000): where it sits in its group. Lower numbers come first.
- **Article** (Markdown, up to 200,000 characters): the text. You can use headings (`##`), numbered and bulleted lists,
  **bold**, tables and links.
- **Published (people can read it)**: whether it's live for the people it's for.

### Linking to other articles

Write links between articles as `/help/<address>`, for example `[Contacts](/help/contacts)`. They open in the reader's
own place: in a client account, an agency or the super admin panel, so the same link works for everyone. Only link to
articles the reader can see (a client account can't open an agency or super admin article).

## Edit, unpublish or delete an article

1. Open the article and click **Edit** (or open it from the list and click **Edit**).
2. Change any field, including the address and **Published**.
3. Click **Save**. You see "Saved".

The edit page header shows whether the article is **Published** or a **Draft**, and "Edited here: "Update built-in
articles" leaves it as it is." for a built-in article you've changed. **View** shows the article as readers see it.

**Unpublish:** untick **Published** and save. The article stays, visible to the platform team only.

**Delete:** click **Delete**, then **Delete** in the dialog. It's removed for everyone. A built-in article comes back the
next time built-in articles are updated; to hide a built-in article for good, unpublish it instead.

## Update built-in articles

The app ships with built-in articles. New ones and improvements arrive with app updates, but they reach the help center
only when someone brings them in:

1. On **Help articles**, click **Update built-in articles**.
2. Click **Update** in the dialog.

What it does:

- **New built-in articles are added**, already published.
- **Built-in articles nobody has edited here are updated** to the new text.
- **Built-in articles you've edited are kept as they are.** An article counts as edited when its title, summary, For,
  area, order or text differ from the built-in version it was last updated to.
- **Nothing is deleted**, including articles you wrote yourself.
- **Published or not stays as you set it.** Unpublishing a built-in article doesn't count as editing it, and updates
  don't publish it again.

You see a summary such as "Built-in articles: 3 added, 5 updated, 40 already up to date, 1 edited here kept as they are
(contacts)." It's safe to run as often as you like.

To take the new built-in text for an article you edited, delete it, then click **Update built-in articles** again: it
comes back as the built-in version.

Things to know:

- If you change a built-in article's **Address**, the next update adds the built-in article again at its original address,
  so you'd have two. Keep built-in addresses as they are.
- If you write your own article at an address a built-in article later uses, the update replaces your article with the
  built-in one. Pick addresses that are clearly your own.

## How it connects

- [Help and support](/help/help-and-support): where client accounts read these articles.
- [Super admin and agencies](/help/admin-overview-and-agencies): the rest of the super admin panel.
- [Connect AI apps (MCP connector)](/help/mcp-connector): connecting an AI app, which can then read and manage articles with the
  tools below.

## Use it from AI apps (MCP)

- `search_help_articles`: search the help center, or list every article without a query; can be limited to one audience.
  Anyone signed in can use it and gets only the articles they may read.
- `get_help_article`: read one article as Markdown by its address, including whether it's published and edited by staff.
- `create_help_article`: platform team only; a new article (a draft unless published is set).
- `update_help_article`: platform team only; change an article's title, summary, audience, area, order, text, address or
  published state.
- `delete_help_article`: platform team only; delete an article for everyone (a built-in one comes back at the next
  sync).
- `sync_help_articles`: platform team only; the same as **Update built-in articles**, returning what was added, updated and
  kept.

## Troubleshooting

- **"Another article already uses that address."** Pick a different address, or edit the existing article.
- **"The address can use lowercase letters, numbers and single dashes (up to 80)."** Remove spaces, capitals and double
  dashes.
- **"Give the article a title."** The title is empty.
- **"The area can use lowercase letters and underscores."** Remove numbers, dashes and spaces from the area.
- **"That article is too long (over 200,000 characters)."** Split it into two articles and link them.
- **"Choose who the article is for."** Pick an option in **For**.
- **"Only support staff can change help articles."** You're not signed in as someone on the platform team.
- **"That article wasn't found."** Someone else deleted it. Go back to the list.
- **An agency says it can't see my article.** Check it's **Published** and **For** is Agencies or Client accounts. Super
  admin articles are never shown to agencies.
- **A built-in article didn't change after an update.** It was edited here, so it was kept. The summary message lists
  those by address.
