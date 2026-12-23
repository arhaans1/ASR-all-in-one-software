---
title: Opportunities (pipelines and deals)
summary: Track sales as deals moving through the stages of a pipeline. Use the board or the list, add and move deals, mark them won, lost or abandoned, filter and act on many at once, set up pipelines, and import or export deals.
area: opportunities
position: 50
---

**Opportunities** is where you track sales. Each **deal** (opportunity) belongs to one contact and sits in a **stage** of a **pipeline**, for example New lead › Contacted › Qualified › Proposal sent › Negotiation. As a deal progresses you move it along, and finally mark it **won**, **lost** or **abandoned**. Open it from **Opportunities** in the sidebar.

Every new client account starts with a **Sales pipeline** with the stages New lead, Contacted, Qualified, Proposal sent and Negotiation. You can add more pipelines for other sales processes, such as webinars or renewals.

## Who can use it

- The account's plan must include **Opportunities**, and you need the **Open opportunities** permission.
- **Add deals** lets you add deals, **Edit and move deals** lets you change and move them, **Delete deals** lets you delete them.
- Creating, renaming and deleting **pipelines and stages**, and the **Deal fields** button, are for admins of the account.
- Every deal belongs to a contact, so you also need the **Contacts** module to add deals ("You need access to Contacts to add deals.").
- **Export** needs the **Export contacts** permission (the file contains contact details).
- If your records setting is "Only records assigned to them", you see only deals you own, and deals of contacts assigned to you.

## The page at a glance

Across the top:

- The **pipeline picker** (the pipeline's name): switch pipelines. Admins also see **New pipeline** in it. The page opens on the pipeline you last picked here; until you pick one, on the first pipeline that has open deals.
- **Edit pipeline** (admins): rename the pipeline and manage its stages.
- **Deal fields** (admins), **Import** and **Export**.
- Under the heading: how many deals are shown and their total value, for example "12 open deals · ₹4,50,000".

Above the deals:

- **Board** / **List**: the two views.
- **Open** / **Won** / **Lost** / **Abandoned**: which deals to show. Open is the default.
- **Filters**, **Card fields** (board only) and **Add deal**.

## Add a deal

1. Click **Add deal** (or the **+** at the top of a stage column to add it straight into that stage).
2. In **New deal**, fill in:
   - **Deal name**, for example "Website + ads package".
   - **Contact**: every deal belongs to a contact. If there are no contacts yet, add one first.
   - **Product** (only when the account has active products and you can open Payments): picking one fills in **Value** with its price (and the deal name, if it's still empty). You can still change the value.
   - **Stage** and **Value (₹)**.
   - Any **deal fields** the account has.
3. Click **Add deal**. You see "Deal added."

### One open deal per contact

By default a contact has only one open deal in a pipeline. If the contact already has one, the form says so, for example "Anita already has an open deal in this pipeline: Braces (New lead). This pipeline allows one open deal per contact, so open that one instead.", and the button becomes **Open that deal**. Won, lost and abandoned deals don't count: once Braces is won or lost, Anita can get a new deal.

The same rule applies everywhere deals are made: a **Create deal** automation step (also from forms, bookings and funnels) updates the contact's open deal instead of adding another. It moves the deal forward to the step's stage (never back) and fills in the value only if the deal has none. An import updates (or skips) the open deal, and a won or lost deal can't be set back to open while the contact has another open deal.

To allow more than one open deal per contact in a pipeline, turn on **Allow duplicate deals** in **Edit pipeline**. Then the form shows "Add another only if it's a separate sale." and the button **Add anyway**, and the Create deal step adds a new deal every time.

You can also add deals from the Contacts list (**Add to pipeline** for many contacts at once), from an automation (**Create deal** step) or through import.

A deal an automation makes (**Create deal**, or **Move deal to stage** when the contact has none) with a value of 0 gets one from what the run knows: in a **Payment received** automation the amount paid, in an **Appointment booked** automation on a paid calendar its product's price, and in a funnel's automations the price of the funnel's checkout product. A value typed in the step is kept.

## Move deals and change their status

On the **Board**:

- **Drag** a card to another stage. With a keyboard: focus the card, press space, use the arrow keys to choose a stage, then press space again (escape cancels).
- **Click** a card to open its panel. There you can change the **Deal name**, **Contact**, **Stage**, **Value (₹)**, **Status** and deal fields, then click **Save deal**.
- Set **Status** to **Won**, **Lost** or **Abandoned** to close the deal. For **Lost**, fill in **Why was it lost?** (for example "Budget, timing, chose a competitor…").
- Use the **Open**, **Won**, **Lost** and **Abandoned** switch to see closed deals, and change a deal back to **Open** if needed.

Each stage column shows its deals and their total value.

### Notes and conversations from a card

- The notes icon on a card opens **Notes** for the deal's contact (shared with your team). Type in **Add a note** and click **Add note**.
- The message icon opens the contact's conversation (if you have Conversations).

### Records

A deal's panel has a **Records** section listing custom object records linked to it. Use **Link a record** to add one, or the unlink icon to remove it. See [Companies and custom objects](/help/companies-and-custom-objects).

### History

A deal's panel has a **History** section, newest first: when the deal was added (in which pipeline and stage), each move to another stage or pipeline, and each change of **value**, **owner** or **status** (Open, Won, Lost, Abandoned). Each line shows the time and who made the change, or **Automatic** when an automation, an import or a form made it. For example: "Stage: New lead → Qualified", "Value: ₹1,200 → ₹5,000". The same moves and changes show in the contact's **Activity** ("Deal moved: …", "Deal updated: …").

### Delete a deal

In the deal's panel, click **Delete deal** and confirm. "This deletes the deal and its card for good. It can't be undone. To keep it on record, set its status to Lost or Abandoned instead."

## Choose what shows on cards

1. On the board, click **Card fields**.
2. Tick the fields to show and use the arrows to set their order: **Contact**, **Value**, **Company**, **Email**, **Phone**, **Contact tags**, **Source**, **Owner**, **Created on**, **Updated on**, and any deal fields.
3. Save.

The default is Contact, Value, Created on and Updated on. "Only you see this choice."

## The list view

Click **List** to see the same deals (of the pipeline and status on screen) as a table: **Deal**, **Contact** (with email or phone), **Stage**, **Value**, **Owner**, **Updated** and **Created**.

- **Search deals, contacts, companies**: matches the deal name, contact name, email, phone, company and owner. The count and total follow the search.
- Click a column heading to sort; click again to reverse. The default is the latest update first.
- Click a deal to open the same panel as on the board.
- Rows show 100 at a time, with **Show more**.

### Act on many deals at once

Tick deals (or the header box to tick every deal the search shows), then use the bar:

- **Move to stage…**: a stage of this pipeline.
- **Set status…**: open, won, lost or abandoned. Deals that leave the status on screen leave the list.
- **Assign owner…**: a team member, or **No owner (clear it)**.
- **Tag contacts**: add a tag to, or remove it from, each deal's contact (a contact with several of these deals counts once). Needs **Edit contacts**.
- **Add to automation…**: starts an active automation for each deal's contact, once per contact. Needs **Edit automations**.
- **Delete**, after a confirmation.

Up to 500 deals at a time. Automations for stage and status changes run as they do on the board.

## Filter deals

Click **Filters** above the board or list:

- **Owner** (or **No owner**), the contact's **tag**, and the contact's **source** (or **No source**).
- **Added**: **Any time**, **Today**, **Yesterday**, **This week** (from Monday), **Last 7 days**, **This month**, **Last month**, **Last 30 days**, **Last 90 days**, **Last year** or **Custom dates…** (a first and a last day, both included). Days follow the account's time zone.
- **Min ₹** and **Max ₹** value (either can be empty).

The stage totals, the header count and the list's bulk bar all follow the filters. The button shows how many are set, for example **Filters (2)**. **Clear filters** removes them. Filters stay while you're on the page; the dates are also in the page's address, and **Export** downloads only those deals.

## Set up pipelines (admins)

### Create a pipeline

1. Open the pipeline picker and choose **New pipeline**.
2. Enter a **Name**, for example "Webinar funnel".
3. Under **Stages**, list the stages, one per line. It starts with New lead, Contacted, Qualified, Proposal sent and Negotiation; change them as you like.
4. Click **Create pipeline**.

Each stage name must be different within the pipeline.

### Edit a pipeline

Click **Edit pipeline**:

- **Rename** the pipeline.
- **Rename a stage**: change its name and click **Save**.
- **Reorder stages**: drag a stage by its handle. You see "Stage order saved."
- **Add stage**: type a **New stage name** and click **Add stage**.
- **Delete a stage**: click its delete icon. If it has deals, choose **Move its deals to** another stage, then **Delete stage**. A pipeline keeps at least one stage.
- **Allow duplicate deals**: off by default, so each contact has one open deal in this pipeline. Turn it on to allow several. Turning it off again doesn't merge or delete any deals; if some contacts already have more than one open deal, it says how many, so you can mark the extra ones won, lost or abandoned, or delete them.
- **Delete pipeline**: "Only possible when it has no deals." The last pipeline can't be deleted.

### Deal fields

Click **Deal fields** to add custom fields to deals, such as budget, expected close date or decision maker. It opens **Custom fields** on the **Deals** tab. Field types and rules are the same as for contact fields; see [Contacts](/help/contacts).

## Import deals from a CSV

1. Click **Import**.
2. Choose the **Pipeline** the deals go into.
3. Drop a CSV file (one deal per row, with the contact's email or phone). Up to 20,000 rows and 5 MB.
4. Check how columns are matched: deal name, stage, status, value, currency, lost reason, the contact's name (or first and last name), email, phone and company, and deal fields. Choose **Don't import** for columns you don't need. You must match the contact's email, phone or name column.
5. Choose the options:
   - **Add contacts that don't exist yet**: deals find their contact by email, then by phone; otherwise the row adds a new contact (with source "Deal import" and the tag you choose). This needs **Import contacts** and counts toward the plan's contact limit.
   - **When the contact already has a deal with the same name in this pipeline** (or, unless the pipeline allows duplicate deals, any open deal there): **Skip that row** (keep the existing deal) or **Update the deal** (change its stage, status, value and fields to what the file says; empty cells change nothing).
6. Import, and keep the page open until it finishes.

Rules: the stage is matched by name (any case); a row with no stage goes to the first stage; a stage the pipeline doesn't have is a problem row. Status is open (default), won, lost or abandoned. Values can be written like `₹1,25,000`. A row without a deal name is named after the contact. Problem rows are listed with their row number and can be downloaded. Each imported deal starts the same automations as one added by hand.

## Export deals

Click **Export** to download the deals of the pipeline and status on screen as a CSV: deal name, pipeline, stage, status, value, currency, lost reason, the contact's name, email, phone and company, the owner, deal fields, and the created and updated dates (in the account's time zone). The file opens in Excel and Google Sheets and can be imported back.

## How it connects

- **Automations** can start when a deal is **moved to a stage (or created in it)**, is **won, lost or abandoned**, or is **stuck in a stage** for a number of days. Steps can **Create deal**, **Move deal to stage**, **Set deal status**, **Update deal (name, value, owner)** and **Remove deal**. See [Automations](/help/automations).
- **Calendars** with round robin can make the booked team member the owner of the contact's open deal. See [Calendars](/help/calendars).
- The **Dashboard**'s **Open deals** widget and [Reporting](/help/reporting) show deal totals and deals won. [Goals](/help/goals) can track deals won.
- Deals of a company's contacts show on the company's page. See [Companies and custom objects](/help/companies-and-custom-objects).
- From [Contacts](/help/contacts), **Add to pipeline** gives many contacts a deal at once, and the **Deals** filter finds contacts with or without a deal.

## Use it from AI apps (MCP)

- `list_pipelines`: pipelines with their stages.
- `export_csv` with `kind: "deals"`: the same CSV as **Export**, for one pipeline and / or status. Needs Export contacts.
- `list_opportunities`: deals by stage (open by default), for one pipeline or all.
- `import_opportunities`: import deals into a pipeline from spreadsheet rows (up to 500 per call), adding missing contacts if you can import contacts.
- `create_opportunity`: add a deal for a contact in a stage. It's refused when the contact already has an open deal in that pipeline (naming that deal); `allow_duplicate: true` adds it anyway only in a pipeline that allows duplicate deals. With `product_id` and no value, the deal takes the product's price.
- `update_opportunity`: move a deal and/or mark it won, lost (with a reason) or abandoned.
- `get_deal_history`: a deal's history: when it was added and each stage, value, owner and status change, with when and who.
- `create_pipeline`, `rename_pipeline`, `delete_pipeline`: manage pipelines. `set_pipeline_duplicate_deals` turns **Allow duplicate deals** on or off.
- `add_pipeline_stage`, `rename_pipeline_stage`, `reorder_pipeline_stages`, `delete_pipeline_stage`: manage stages.
- The list view's bulk bar, on up to 500 deals: `bulk_update_deals` (move to a stage and / or mark won, lost or abandoned), `bulk_assign_deal_owner`, `bulk_tag_deal_contacts`, `bulk_add_deal_contacts_to_automation` and `bulk_delete_deals`.

## Troubleshooting

- **"No pipelines yet"**: an admin needs to create one.
- **"Add a contact first; every deal belongs to one."**: add a contact, then the deal.
- **"Only admins can change pipelines."**: ask an admin of the account.
- **"This pipeline still has N deals. Move or delete them first."**: deals can't be moved between pipelines, so delete the pipeline's deals first (won, lost and abandoned ones count too). Use **Export** first if you want a copy.
- **"… This pipeline allows one open deal per contact, so open that one instead."**: open the contact's deal, or close it (won, lost or abandoned) first. To allow several open deals per contact, turn on **Allow duplicate deals** in **Edit pipeline**.
- **"… can't be open: its contact already has an open deal in this pipeline …"**: close the contact's other open deal first, or allow duplicate deals in the pipeline.
- **"You need at least one pipeline."**: the last pipeline can't be deleted.
- **"A pipeline needs at least one stage."**: add another stage before deleting this one.
- **"Choose a stage to move this stage's deals to."**: pick a stage under **Move its deals to**.
- **"The stages changed while you were editing. Refresh and try again."**: someone else changed the stages; reload the page.
- **"Those deals no longer exist, or you can't change them."**: they were deleted, or are outside the deals you're allowed to change.
- **"You can't import contacts, so rows need the email or phone of an existing contact."**: without **Import contacts**, every row must match an existing contact.
- **I don't see the Export button**: it needs the **Export contacts** permission.
