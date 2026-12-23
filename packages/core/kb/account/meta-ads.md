---
title: Meta Ads
summary: See Facebook and Instagram ad results for the client's ad accounts, build and launch campaigns that start paused, and send events to Meta with datasets (Pixel and Conversions API).
area: meta_ads
position: 240
---

Meta Ads brings the client's Facebook and Instagram advertising into the account. It has three tabs:

- **Dashboard**: spend, results and costs read straight from Meta, next to the leads and sales recorded in the app.
- **Campaigns**: build a campaign (objective, budget, audience, placements and the ad) and create it in Meta. Every
  campaign is created **paused** and only spends money after someone clicks **Activate**.
- **Settings**: connect Meta, link ad accounts, choose what counts as a result and which Page the ads run as.

Open it from **Meta Ads** in the left menu of a client account. The ads themselves are billed to the client's own ad
account by Meta; nothing is billed through the app.

Meta datasets (Pixel and Conversions API), which send website and sales events back to Meta, are set up under
**All pages → Tracking**. They are explained at the end of this article.

## Who can use it

- The **Meta Ads** module must be on the account's plan.
- **Open Meta Ads** (`meta_ads.view`): see the dashboard and the campaign list.
- **Connect and change Meta Ads** (`meta_ads.manage`, sensitive): connect Meta and change the ad accounts and ad
  identity. The **Settings** tab is shown to account admins and agency members.
- **Accounts your agency manages** (Managed by agency): only your agency connects Meta and links ad accounts. The
  account's own owner, admins and members see the dashboard and campaigns (as their permissions allow) but no Settings
  tab; the page says "Your agency manages your Meta ad accounts. Ask them to link one." Your agency's owner and people
  with **Connect Meta and link ad accounts** still manage it, from the agency's Meta Ads page or inside the account.
  **Self-managed** accounts connect their own Meta as described below.
- **Create and activate Meta ad campaigns** (`meta_ads.launch`, sensitive): build, create, activate and pause
  campaigns. Agency owners, admins and managers and account owners and admins have it. Others need it given to them.

Your agency can also see every client's Meta results from its own Meta Ads page (see
[Agency Meta Ads](/help/agency-meta-ads)).

## Connect Meta

There are three ways the account can read the client's ads. Your agency may already have done this; if so, the
Settings tab says "Using your agency's Meta connection." On an account your agency manages, only the agency can use
options 2 and 3.

1. **Your agency's connection**: if the client's ad account is shared with your agency's business portfolio, your
   agency links it for you. Nothing to do on your side.
2. **Continue with Facebook** (Settings → **Meta connection**): log in with Facebook and pick your business, ad
   accounts, Page and Instagram account. Creating campaigns needs the ads_management, Pages and Instagram permissions.
   Some connections expire after about 60 days; the card shows "Works until …; refresh before then".
3. **System user access token**: paste a token from the client's own Meta Business Settings (System users → Add →
   Assign assets: your ad accounts and Page → Generate new token with ads_read, plus ads_management, pages_show_list and
   pages_read_engagement to create campaigns). Click **Check and connect**. These tokens don't expire.

To disconnect, click **Disconnect** in the Meta connection card. Reports and ad tools stop until Meta is connected
again. Ad accounts linked with your own connection are unlinked; ones on your agency's connection stay.

**Refresh accounts**: ad accounts, Pages and Instagram accounts added in Meta later don't appear by themselves. Click
**Refresh accounts** to load them (with Facebook Login, you tick the new items in Facebook's window again). With a
system user token, assign new items to the system user in Meta Business Settings first.

## Link ad accounts

1. Go to **Meta Ads → Settings**.
2. Under **Ad accounts**, choose one from **Ad account to add** and add it. You can link several.
3. Each linked account shows which connection reads it ("Own connection" or your agency's) and an **Unlink** button.
4. Click an account to see its **Results** and **Ad identity** cards.

An account can only be linked if the chosen connection can see it. Only agency members can link with the agency's
connection.

### Results: what counts as a result

For each linked ad account, under **Results**, click **Edit settings** and choose **What counts as a result**:

- **Match Ads Manager**: every campaign, each counting the result it optimises for.
- **Sales**: only campaigns optimising for purchases (and the custom conversions you pick). Shows ROAS.
- **Appointments**: only campaigns optimising for bookings (and chosen custom conversions).

You can also tick custom conversions under **Count these events**, and limit the dashboard to campaigns whose name
contains a word (**Only campaigns whose name contains**).

### Ad identity

Under **Ad identity**, pick the **Facebook Page** the ads run as and, optionally, an **Instagram account** (or **Use the
Page (no Instagram account)**). New campaigns start with this choice and can change it.

## Read the dashboard

1. Open **Meta Ads** (the **Dashboard** tab).
2. Pick a date range: **Today**, **Yesterday**, **This week**, **Last 7, 14, 30, 90 or 365 days** (ending yesterday), **This month**,
   **Last month**, **Lifetime** or **Custom dates…**.
3. With several ad accounts, **All accounts** adds them up; click an account's pill to see one. Amounts in different
   currencies are never added together: each currency gets its own section.

You see numbers such as amount spent, results and cost per result, ROAS (for sales), landing page views, CPM,
impressions, reach and outbound clicks, compared with the previous period, plus charts of spend and results by day (or
week) and a table of campaigns and ads.

**From this app** shows the new contacts (leads) and paid orders recorded in this account over the same dates. "From
ads" means the visitor's tracking shows a Meta ad (an fbclid or a Facebook or Instagram UTM source). It shows **Leads**,
**Cost per lead from ads**, **Sales**, **Revenue** (before refunds) and **ROAS from ads**. ROAS is only shown when the
orders and the ad account use the same currency.

## Campaigns, ad sets, ads and creatives

Under the dates, the view tabs are **Overview** (the dashboard above) and **Campaigns**, **Ad sets**, **Ads** and
**Creatives**. They use Meta's numbers that the app saves about every hour, for any date range.

1. Open **Campaigns**. With the **Standard** view each row shows spend, impressions, reach, clicks, CTR, unique
   outbound CTR, CPM and Meta's leads next to what this account recorded from that campaign: **CRM leads**,
   appointments **booked** and **showed**, **sales**, **revenue**, **CPL**, **cost per booking**, **CAC** and **true
   ROAS**. Choose other columns with a view (below).
2. Click a campaign to see its ad sets, and an ad set to see its ads. The breadcrumb at the top goes back; **Clear
   filter** shows everything again.
3. Search by name or id, pick **Active** to see only what's running now, and sort by any column (click its heading or
   use **Sort by**).
4. **Creatives** ranks your ads with their picture, text and a **Preview the ad** link. Sort by spend, true ROAS,
   revenue, CRM leads, CPL, unique outbound CTR or, for videos, the 3-second view rate and how many watched 25%, 50%,
   75%, 100% and to ThruPlay.

**First touch / Last touch** chooses which ad click a lead or sale counts for. A lead or sale is matched to a campaign,
ad set or ad by the ids in its tracking link (`utm_campaign_id` or `utm_id`, `utm_adset_id`, `utm_ad_id`), or by the
name (`utm_campaign`, `utm_adset` or `utm_term`, `utm_ad` or `utm_content`) when only one has that name. Add the ids to
your ads' URL parameters for exact matches, for example
`utm_source=facebook&utm_id={{campaign.id}}&utm_adset_id={{adset.id}}&utm_ad_id={{ad.id}}&utm_campaign={{campaign.name}}&utm_content={{ad.name}}`.
Results that match nothing are counted under **Not matched**. Amounts in different currencies are never added
together, and true ROAS is only shown when the ad account and the orders use the same currency.

## Create a campaign

1. Go to **Meta Ads → Campaigns** and click **New campaign**.
2. If several ad accounts are linked, pick the **Ad account**. Pages, Instagram accounts and pixels load for that
   account.
3. **Campaign** ("What you want, and how much to spend"):
   - **Campaign name** and **Objective** (Traffic, Leads, Sales, Engagement or Awareness).
   - **Special ad categories** if the ads are about credit, employment, housing, social issues or politics, or online
     gambling, and the **Countries the ads run in**. Housing, employment and credit force ages 18 to 65, all genders and
     a 25 km city radius, as Meta requires.
   - **Budget**: **Campaign budget (Advantage+)** or **Ad set budget**, **Daily** or **Lifetime** (a lifetime budget
     needs an end date), in the ad account's currency.
4. **Ad set** ("Who sees it, when, and what Meta optimises for"):
   - **Ad set name**, **Performance goal**, and for website sales or leads the **Pixel (dataset)** and **Conversion
     event**.
   - **Start** and **End**.
   - **Locations**: search countries, states or cities. Cities include a 25 km radius.
   - **Age from**, age to, **Gender** (All, Men, Women).
   - **Detailed targeting (interests, behaviours, demographics)** using Meta's search.
   - **Advantage+ audience** lets Meta reach beyond these settings (age from must be 25 or lower, to 65+).
   - For EU countries, **Paid for by (EU)** and **Beneficiary (EU)**.
5. **Placements** ("Where the ad shows"): **Advantage+ placements** (Meta picks, recommended) or pick exactly where the
   ad shows, by platform and device. The builder warns about Meta's pairing rules (for example Audience Network needs
   Facebook Feed). Click **Check with Meta** to see which positions Meta won't use for this goal.
6. **Ad** ("Identity, media, text and link"):
   - **Facebook Page** and **Instagram account**.
   - **Format**: **Single image** or **Single video**, picked from the [Library](/help/library). Images: PNG, JPG or
     WebP up to 30 MB. Videos: MP4 or MOV.
   - **Primary text**, **Headline**, **Description**, **Call to action**, **Website URL**.
   - **URL parameters (UTM)**: add parameters with Meta's macros such as `{{campaign.name}}` or `{{ad.name}}`. They are
     added to the link when the ad runs; the preview shows the final link.
   - **Advantage+ creative enhancements**: a master switch plus a checkbox per enhancement. When off, every
     enhancement is explicitly turned off (Meta turns several on by default). **Add music** is one of them.
7. Under **Ready to create?**, fix any highlighted problems, then either click **Save draft** or create it in Meta.

You can **Edit** or delete a campaign while it is still a draft.

## Launch, activate and pause

1. On the campaign's page, click **Create in Meta (paused)**. The app uploads the media and creates the campaign, ad
   set, creative and ad one by one. Videos can take a while ("Meta is preparing the video"); the page carries on by
   itself.
2. When it says "Created paused. Nothing spends until you activate it.", check it. **Where Meta will show it** lists the
   placements Meta accepted. **Open in Ads Manager** opens it in Meta.
3. Click **Activate** and confirm. Meta reviews the ad first, then it starts spending the budget.
4. Click **Pause** to stop it.

Statuses: **Draft**, **Creating in Meta…**, **Meta is preparing the video**, **In Meta, paused**, **Active** and
**Failed**.

Once a campaign exists in Meta, its settings can't change on this page: change them in Ads Manager or from a connected
AI app (below), or click **Duplicate** to make an editable copy.

If Meta refuses a step, the page shows Meta's own explanation, the step, the field Meta blamed and a trace id for Meta
support. Fix the problem and click **Try again**: it carries on from the failed step and never makes duplicates.

## Meta datasets (Pixel and Conversions API)

A dataset (pixel) lets your pages load the Meta Pixel and lets the server send events (Conversions API), so Meta can
measure and optimise your ads. Go to **All pages → Tracking** (admins can change it).

1. Under **Meta datasets**, click **Add dataset**.
2. Fill in **Name** (for example "Main pixel"), **Dataset ID** (Events Manager → your dataset → Settings), the
   **Conversions API token** (Settings → Conversions API → Generate access token) and an optional **Test event code**
   (Events Manager → Test events). The token is stored encrypted and is never shown again.
3. Click **Add dataset**, then send a test event and check Events Manager → Test events.
4. Under **Every page**, choose the **Default Meta dataset (all published pages)**, or click **Make default** on the
   dataset. A funnel can pick its own on its Tracking tab.
5. Turn **Automatic Meta events** on or off: **Lead on form submit**, **Schedule on booking**, **Purchase on paid
   order**, **Subscribe / StartTrial for subscriptions**, **CompleteRegistration on webinar registration**, and
   **ViewContent on every page**. Some events can be sent under another name. PageView is always sent, by the Pixel
   and from the server with the same event id (so Meta counts it once). Each form picks its own event name in its settings.
6. Click **Save tracking**.

Things to know:

- The Pixel loads on every published page with a dataset (your own domain and the app's page links); point ads at your
  own domain. For Meta, also verify the domain in Business Settings → Brand safety → Domains.
- **Tracking health** at the top of the page checks the setup before ads run: a default dataset, published funnels
  without a dataset, a test event code still on, the token (**Check token** asks Meta without sending an event) and the
  last event Meta accepted. A red alert shows when Meta rejects the token or events keep failing.
- **Switch off** a dataset to stop pages and funnels loading its Pixel. The dataset stays in Meta.
- **Recent events** lists Conversions API events (automatic, from automations and from page events) as sent, skipped
  or failed, with the reason. They are kept for 90 days.
- In automations, the **Send Meta event** step sends any event you choose to a dataset. See
  [Automations](/help/automations).

More on pages and funnels in [Funnels and websites](/help/funnels-and-websites).

## Choose your cards and columns

The cards at the top of the **Overview** ("Ads to revenue") and the columns of the **Campaigns**, **Ad sets** and
**Ads** tables follow the open **view**. The chips under the view tabs switch views in one click:

- **Standard**: spend, leads, appointments, sales and what each costs.
- **Call funnel / Lead gen**: leads to booked calls to shows to sales.
- **E-commerce / Low-ticket**: purchases, revenue, CAC and ROAS (Meta's and the CRM's).
- **Creative testing**: hook and hold rates, click-through and cost per lead.
- **Executive summary**: the few numbers that matter: spend, revenue, ROAS and CAC.

To change one:

1. Click **Customize**.
2. On **KPI cards** or **Table columns**, tick the metrics you want. They're grouped as **Delivery**, **Engagement**,
   **Video**, **Meta conversions**, **CRM & Revenue**, **Unit economics** and your **Custom metrics** (up to 16 cards
   and 24 columns).
3. Use the arrows to change the order, or **Remove**. **Reset** goes back to the view you started from.
4. Click **Apply** to try it (only for you, in this page's address; it applies the cards and the columns together),
   or **Save as a new view**: give it a name and
   choose **Pin** (a chip above the dashboard), **Open by default** and, with **Connect and change Meta Ads**, **Share
   with the team**.

Pick a saved view from **Saved views**. With a saved view open, **Customize** can save your changes to it, pin or unpin
it, make it the default, or delete it. Your own default opens before the team's; without either, **Standard** opens.
Views you save for yourself are only seen by you.

## Custom metrics

Make your own numbers from the others with a formula. In **Customize**, open **Custom metrics**:

1. Click a template to start from it, or **New metric**. Templates:
   - **Abandoned carts**: add to carts minus purchases (Meta's numbers).
   - **Money lost on abandoned carts**: abandoned carts × average order value.
   - **Money lost on no-shows**: (booked − showed) × close rate × average deal value.
   - **Money lost on lost deals**: the value of deals lost or abandoned.
   - **Unconverted pipeline value**: open plus lost deal value.
2. Give it a name and a formula. Use metric names from **Insert a metric** (for example `meta_add_to_cart`, `booked`,
   `aov`), numbers, `+ - * /` and brackets. Percentages count as fractions (a 2% CTR is 0.02) and CRM money is in
   rupees, so `(booked - showed) * 5000` is ₹5,000 for each no-show. A pipeline's stages are in the list too: the
   deals from Meta ads that reached the stage, and their value.
3. Choose how it's shown (money, CRM money, count, percent, decimal or ROAS), whether lower is better (sorted cheapest
   first), and, with **Connect and change Meta Ads**, **Share with the team**.
4. Click **Preview** to see its value for the dates shown, then **Save**. Tick **Card** or **Column** to show it.

Custom metrics work like any other: as KPI cards, table columns, a sort, and in saved views. A result shows **—** when
it can't be worked out (dividing by zero, or adding Meta's money to the CRM's when they're in different currencies).

## Funnel

The **Funnel** tab shows the whole path from the ads to the money: **Impressions** and **Link clicks** (Meta), then
the **CRM leads** whose first or last touch was a Meta ad and who came in during the dates shown, and of those people,
how many **Booked**, **Showed**, **Got a deal**, reached each **stage** of a pipeline, **Won** and **Paid**. Each step
shows the rate from the step before and what dropped off (people and deal value). Cards below show the leaks:
no-shows, lost deals, deals still open and carts Meta saw abandoned.

Narrow it to a **Campaign**, **Ad set** or **Ad**, switch between first and last touch, and pick the **Pipeline**
whose stages to show (or **All pipelines**).

## Use it from AI apps (MCP)

If the account is connected to an AI app (see [MCP connector](/help/mcp-connector)):

- `get_meta_ads_report`: the dashboard (spend, results, ROAS, by day and campaign) plus the app's leads, sales and
  revenue for the same dates.
- `get_meta_ads_breakdown`: campaigns, ad sets, ads or creatives with Meta's numbers next to the CRM leads,
  appointments, sales and revenue from each, by first or last touch (with a view's columns for each row).
- `list_meta_ads_metrics`: every metric you can show as a card or column, by category, and the presets.
- `list_meta_ads_views`, `create_meta_ads_view`, `update_meta_ads_view`, `pin_meta_ads_view`,
  `set_default_meta_ads_view` and `delete_meta_ads_view`: saved views (cards and columns, custom metrics too), pinned
  chips and which view opens by default.
- `list_meta_ads_custom_metrics`, `create_meta_ads_custom_metric`, `update_meta_ads_custom_metric`,
  `delete_meta_ads_custom_metric` and `preview_meta_ads_custom_metric`: custom formula metrics, their templates, and
  their value for some dates (create can add one to a saved view).
- `get_meta_ads_funnel`: the Funnel tab's steps, drop-offs and leaks.
- `list_meta_ad_accounts`: linked ad accounts and the ones the connections can see (can refresh).
- `list_meta_pages`: Pages, Instagram accounts and pixels an ad account can use, and the saved ad identity.
- `search_meta_interests` and `search_meta_locations`: targeting and location search.
- `check_meta_placements`: the builder's **Check with Meta** for placements, before creating the campaign.
- `list_meta_campaigns` and `get_meta_campaign`: campaigns, their status and errors.
- `create_meta_campaign`: build a campaign and create it in Meta, paused (or save a draft).
- `launch_meta_campaign`: create a saved draft in Meta, or carry on after a failure.
- `set_meta_campaign_active`: activate or pause a campaign (the AI should ask you first).
- `list_live_meta_campaigns`, `list_live_meta_adsets` and `list_live_meta_ads`: everything in a linked ad account as Meta
  has it now, including campaigns made in Ads Manager.
- `set_meta_object_status`: turn any campaign, ad set or ad on or off (the AI should ask you before turning one on).
- `update_meta_campaign` and `update_meta_adset`: change the name, budget, spend cap, bid, end date, goal or audience of
  any campaign or ad set. Amounts are in the ad account's currency.
- `create_meta_adset` and `create_meta_ad`: add an ad set to any campaign, or an ad from the Library to any ad set. Both
  start paused.
- `delete_meta_campaign_draft`: delete a draft that was never created in Meta.
- `list_linkable_meta_ad_accounts`, `link_meta_ad_account` and `unlink_meta_ad_account`: link or unlink ad accounts
  (admins).
- `list_meta_custom_conversions` and `update_meta_ad_account_settings`: choose what counts as a result and the
  campaign name filter.
- `set_meta_ad_identity`: the Page and Instagram account ads run as.
- `list_meta_datasets`, `save_meta_dataset`, `send_meta_test_event`: datasets and test events.
- `get_tracking` and `set_tracking`: the site's or a funnel's dataset, code and automatic events.

The same permissions apply as in the app. Tokens are never returned.

## Troubleshooting

- **"Your agency will link your Meta ad account here."** or **"No ad account linked yet"** Ask your agency to link it,
  or an admin can connect Meta in Settings.
- **"Meta isn't connected for this account. Connect it in Meta Ads → Settings."** Connect again; a Facebook Login
  connection may have expired.
- **"That connection can't see this ad account. Assign it to the token in Meta Business Settings, then refresh."**
  Assign the ad account to the system user (or tick it in Facebook Login), then click **Refresh accounts**.
- **"Meta shows no Pages for this ad account. Assign the Page to the token in Meta Business Settings."** Give the
  connection access to the Page in Meta.
- **"Only admins can connect Meta for this account."** Ask an account admin or your agency.
- **"Your agency manages your Meta ad accounts. Ask them to link one."** The account is managed by your agency, so only
  the agency connects Meta and links or unlinks ad accounts. Ask your agency, or ask them to make the account
  self-managed.
- **"…the connection is missing the ads_management permission for this ad account…"** Reconnect Meta (Meta Ads →
  Settings, or your agency's Meta Ads page if it uses the agency's connection) with a token that includes
  ads_management, and give it full control of the ad account and Page.
- **"You don't have permission to activate Meta campaigns here."** You need "Create and activate Meta ad campaigns".
- **"This campaign is already in Meta, so its settings can't change here. Duplicate it to make a new one."** Use
  **Duplicate**, or change it in Ads Manager.
- **"This campaign is being created right now. Give it a minute, then refresh."** Wait for the current run to finish.
- **"The image is over 30 MB. Pick a smaller one."** or **"Pick a video (MP4 or MOV) for a video ad."** Choose a
  different file from the Library.
- **"Meta couldn't process the video… Check it plays, then retry."** Check the video file plays, then click **Try
  again**.
- **Facebook Login fails for client ad accounts.** Until Meta finishes reviewing the app's ads_management permission,
  Facebook Login only works for some accounts. Use a system user token or your agency's connection instead.
- **Numbers differ from Ads Manager.** Check **What counts as a result** and any campaign name filter in Settings, and
  that the same dates are picked.
