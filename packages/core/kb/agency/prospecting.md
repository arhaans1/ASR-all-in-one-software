---
title: Prospecting (website audits)
summary: Audit the website of a business you want to win, get a score out of 100 with what's missing and how to fix it, and print or save the report as a PDF to send them.
area: prospecting
position: 100
---

Prospecting helps you win new clients. You type in the website of a business you'd like to work with, the app reads
the site and scores how well it gets found on Google, turns visitors into leads, tracks ads and earns trust. Each miss
comes with a plain fix written for the business owner, so the report doubles as your pitch. Find it under
**Prospecting** in the agency menu (`/agency/<your agency>/prospecting`).

Audits belong to your agency, not to a client account. Everyone on your agency team sees the same list.

## Who can use it

- Everyone on your agency team can open **Prospecting**, run audits and open every audit.
- An audit can be deleted by the person who ran it, or by someone with the **Invite and change agency staff**
  permission (agency owners and admins by default). See [Agency team and roles](/help/agency-team-and-roles).

No plan feature or client account is needed.

## Run an audit

1. Go to **Prospecting** and click **New audit**.
2. In **Audit a website**, fill in:
   - **Business name** (required, up to 120 characters), for example "Green Leaf Yoga Studio". It appears on the report.
   - **Website** (required). Just the address is enough, for example `greenleafyoga.in`. If you type `http://`, it's
     read as `https://`. Public websites only.
3. Click **Run audit**.

The app reads the site's public home page, plus its `robots.txt` and `sitemap.xml`. This can take a little while for a
slow site. When it's done, the report opens and the audit is added to the list.

## Read the report

At the top you see:

- The **overall score out of 100**, coloured green (**Good**, 80 and above), amber (**Needs work**, 50 to 79) or red
  (**Poor**, below 50).
- The business name, the website address the app ended up on (after any redirects), and how many checks need attention
  (for example "7 of 25 checks need attention").
- "Prepared by <your agency> on <date>".

Below that are four area scores, each a percentage, then each area's checks. Every check shows a tick or a cross, what
was found, and for misses, **How to fix** in plain words.

The 25 checks:

| Area | Checks |
|---|---|
| **Found on Google** | Page title (10 to 65 characters), search description (50 to 160 characters), one main heading, works on phones, loads quickly (within 2.5 seconds and 1.5 MB), sitemap, robots.txt, image descriptions (at least 80% of images), share preview image, canonical address, site icon, page language set |
| **Turns visitors into leads** | Enquiry form, tap to call, WhatsApp button, website chat (common chat widgets are recognised), online booking (common booking tools and booking links are recognised) |
| **Ad tracking** | Meta Pixel, Google Analytics or Tag Manager, Google Ads tracking |
| **Trust** | Phone and email shown, address and map, reviews or testimonials, at least two social profiles, privacy policy |

Checks are weighted (an enquiry form counts for more than a site icon, for example). An area's score is the share of its
weight that passed, and the overall score is the share of all the weight.

The footer notes what was checked and how long the home page took to download, with its size.

**Good to know:** only the home page is checked. A contact form or booking link on another page won't count. If a site
answers every address with its home page, that doesn't count as having a sitemap or robots.txt.

## Send the report to the prospect

1. Open the audit from the list (click the business name).
2. Click **Printable report**. It opens in a new tab without the app's menus.
3. Click **Print or save as PDF** and choose your printer or "Save as PDF" in your browser's print window.
4. Send the PDF to the prospect by email or WhatsApp.

The printable report only opens for signed-in members of your agency. There is no public link, so always send the PDF,
not the address of the page.

## Manage audits

The list on **Prospecting** shows up to the last 100 audits, newest first, with the **Business**, **Website**,
**Score** (with its grade) and **Run on** date.

To delete one, click **Delete** on its row and confirm. You only see **Delete** on audits you ran, unless you can manage
the agency team.

To re-check a site after changes, run a new audit. Old audits aren't updated.

## How it connects

Most fixes in the report are things the app does for a client once they sign up: forms, booking calendars, website chat
with AI replies, WhatsApp, the Meta Pixel and review requests. When a prospect becomes a client:

- Create their workspace in [Client accounts](/help/client-accounts), optionally from a template
  ([Templates and snapshots](/help/templates-and-snapshots)).
- Inside the account, build pages and forms ([Funnels and websites](/help/funnels-and-websites),
  [Forms](/help/forms)), add booking ([Calendars](/help/calendars)), chat ([Website chat and AI
  replies](/help/website-chat-and-ai-replies)) and reviews ([Reputation](/help/reputation)).

## Use it from AI apps (MCP)

- `run_website_audit`: audits a prospect's website for the agency (business name and website) and saves it for the team.
  Returns the scores, what failed with how to fix it, and the report link.
- `list_website_audits`: the agency's saved audits, newest first (up to 100), with business, website, score and report
  link.
- `get_website_audit`: one saved audit with its scores, failed checks (and how to fix each) and passed checks.

## Troubleshooting

- **"Type the website's address."** or **"Type the business's name."** Both fields are required.
- **"That isn't a web address."** Check the spelling. The address needs a domain with a dot, such as `example.com`.
- **"Couldn't open https://<site>. Check the address; the site may be down or may not work over https."** The site
  didn't answer within 15 seconds, or doesn't work over https. Try again later, or check the site in your browser.
- **"<site> answered 404."** (or another number) The site returned an error for its home page. Check the address.
- **"That address isn't public: <site>"** or **"The address doesn't resolve: <site>"** Only public websites can be
  audited. The domain may be misspelled or not set up yet.
- **"That address redirects too many times."** The site sends visitors around more than 5 redirects. Try the final
  address you land on in your browser.
- **"That address isn't a web page."** The address points to a file (such as a PDF), not a web page.
- **"Only the person who ran this audit, or an admin who manages the team, can delete it."** Ask the person who ran
  it, or an agency owner or admin.
- **The score seems wrong for a check.** The app only reads the home page's code. Things loaded later by scripts, or on
  other pages, may not be seen.
