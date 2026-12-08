# Prospecting

GoHighLevel's prospecting tool, for agencies: type in the website of a business you want to win, get a scored audit
of what you could fix for them, and send them the report.

## Running an audit

Agency → **Prospecting** → **New audit**: the business's name and its website (`greenleafyoga.in` is enough; `http://`
is read as `https://`). The app reads the site's public home page, `robots.txt` and `sitemap.xml` and opens the report.

Reading is limited like every outgoing request (`packages/core/src/webhook-out.ts`): public https addresses only,
private and internal addresses refused, every redirect checked again (at most 5), 15 seconds and 2 MB for the page.
`robots.txt` and `sitemap.xml` that come back as web pages (sites that answer every address with their home page)
don't count. Nothing from the site is stored except the results.

## The report

25 checks in four areas, each weighted; an area's score is the share of its weight that passed, and the overall score
is the share of all weight (Good from 80, Needs work from 50, Poor below):

| Area | Checks |
| --- | --- |
| Found on Google | Page title (10–65 characters), search description (50–160), one main heading, works on phones, loads quickly (2.5 s / 1.5 MB of HTML), sitemap, robots.txt, image descriptions (80%), share preview, canonical address, site icon, language set |
| Turns visitors into leads | Enquiry form, tap to call, WhatsApp button, website chat (known widgets), online booking (known booking tools) |
| Ad tracking | Meta Pixel, Google Analytics / Tag Manager, Google Ads tag |
| Trust | Phone and email shown, address and map, reviews or testimonials, two or more social profiles, privacy policy |

Each miss says what was found and how to fix it, worded for the business owner, so the report doubles as the pitch.
**Printable report** opens `/prospect/<id>` without the app's menus: **Print or save as PDF**. It's for signed-in
members of the agency only; there is no public link.

## Who sees what

`prospect_audits` belongs to the agency (no client account): every member of the agency sees and runs audits; an
audit is deleted by the person who ran it or by someone with `team.manage` (row-level security,
`0813_prospect_audits_fns.sql`). Code: `packages/core/src/prospecting.ts`; pages under
`apps/web/src/app/agency/[agencyId]/prospecting` and `apps/web/src/app/prospect/[auditId]`. Tests:
`packages/core/test/prospecting.test.ts`, e2e `186-prospecting.spec.ts` (the mock server plays the prospect's site at
93.184.216.34).

The AI connector runs and reads audits too: `run_website_audit`, `list_website_audits`, `get_website_audit`
(docs/MCP-TOOLS.md "Website audits").
