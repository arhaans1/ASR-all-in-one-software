---
title: Meta Ads for your agency
summary: Connect your agency's Meta once (with Facebook or a Meta Business system user), link each client's ad accounts, and see every client's Facebook and Instagram ad results next to the leads and sales recorded in the app.
area: meta_ads
position: 120
---

The agency's **Meta Ads** page (`/agency/<your agency>/meta-ads`) lets you watch Facebook and Instagram ads for all your
clients in one place. Every client account is listed on the left with its status. Pick one to see its full ads
dashboard and campaigns, or pick **All clients** for one table of everyone's spend, leads, sales and return on ad spend
(ROAS).

Reporting is read-only and free: nothing is changed in any ad account. Ads themselves are billed to each ad account by
Meta.

## Who can use it

- Everyone on your agency team can open the page.
- The **agency owner**, and anyone whose agency role has **Connect Meta and link ad accounts**, can connect, replace or
  disconnect the agency's Meta connection and link or unlink client ad accounts here. Everyone else sees "Ask your
  agency owner for the Connect Meta permission."
- To give it to your media buyers, open **Roles** in the agency menu, edit their custom role (for example "Agency
  Operator") and tick **Connect Meta and link ad accounts** under the agency permissions. It's a sensitive permission
  and starts off for custom roles. Agency admins, managers and staff don't have it unless you add it to a custom role.
- You only see a client's dashboard if you have the Meta Ads module in that client account. Otherwise the page says
  "Meta Ads isn't open to you in this account".
- **New campaign** shows only to people with the **Create and activate Meta ad campaigns** permission in that client
  account (agency owners, admins and managers, and the client's owner and admin, by default).
- The app's own numbers follow your access too: without Contacts or Payments in an account, you see zero leads or sales
  there.

The client account needs the Meta Ads feature on its plan (see [Plans and features](/help/plans-and-features)).

## Connect your agency's Meta

There are two ways to connect. Either one reads the ad accounts you then link to each client.

### Continue with Facebook

1. Go to **Meta Ads** in the agency menu and click **Connection**.
2. Click **Continue with Facebook**, sign in and pick the business, ad accounts and Pages to share.
3. You come back to the Meta Ads page with "Connected with Facebook. It can see <number> ad account(s); link them to
   clients below."

This uses your own Facebook login, so it sees the ad accounts your Facebook profile and business portfolio give you.
A Facebook login lasts about 60 days. **Connection** shows the date it runs out (in amber in its last 10 days):
click **Reconnect with Facebook** before then, or save a system user token instead, which doesn't expire.

Until Meta approves the app for ads management, only people with a role on the ASR Media Pro Meta app can finish
Continue with Facebook. Everyone else uses a system user token.

### Paste a system user token

A system user token comes from a "system user" in your Meta Business portfolio. It reads every ad account you share
with that system user, and it never expires.

**In Meta Business Settings:**

1. Go to **System users** and click **Add** to create one.
2. Click **Assign assets** and add your clients' ad accounts with **View performance**.
3. Click **Generate new token** and tick the **ads_read** permission. Copy the token.

**In the app:**

1. Go to **Meta Ads** in the agency menu and click **Connection** (it's open already while nothing is connected).
2. Paste the token into **System user access token**.
3. Fill in **App secret** only if your Meta app requires it.
4. Click **Check and save**.

The app checks the token with Meta and shows "Connected. This token can see <number> ad accounts." The **Connection**
button then shows the last four characters of the token (or "Facebook Login" for a Facebook connection). Saving a
token replaces a Facebook connection, and continuing with Facebook replaces a token.

To swap the token, open **Connection**, paste the new one into **Replace token** and click **Check and save**. To remove
it, click **Disconnect** and confirm ("Client ad accounts linked through it are unlinked.").

## Link a client's ad accounts

1. On **Meta Ads**, pick the client account on the left.
2. Click **Link ad account** (or **Add ad account** if it already has one).
3. Choose the ad account from **Choose an ad account to add…**. The list shows the ad accounts your agency's token can
   see, with their business name.

The ad account is added to that client ("Linked <name>."). A client can have several ad accounts; linking adds one and
never replaces another. If every ad account is already linked, the list says "All the agency's ad accounts are linked".

Clients of **self-managed** accounts can also connect their own Meta (with Facebook or their own token) in their
account's Meta Ads settings. Those ad accounts show here too, with a **Client's connection** badge. See
[Meta Ads](/help/meta-ads).

On accounts **managed by your agency**, only your agency connects Meta and links ad accounts: the client's own owner,
admins and members can't (they see "Your agency manages your Meta ad accounts. Ask them to link one."). If such an
account already has the client's own connection (for example "Own Meta connection, no ad account picked", or one made
while it was self-managed), nothing is deleted: its linked ad accounts keep reporting, the client just can't change
them. To take over, pick the client and click **Disconnect client's Meta** and confirm ("Disconnected the client's own
Meta connection."), then link your agency's ad accounts.

**Unlink an ad account:** open **Ad accounts (<number>)** above the dashboard, click **Unlink** next to it and confirm.
Its numbers leave this client's dashboard; campaigns made in it stay listed.

## Client statuses

Each client in the left list has a coloured dot and a short note:

- Green, **Linked**: for example "Agency's Meta connection", "Client's own Meta connection", or "3 ad accounts · Client's
  and agency's Meta connections".
- Grey, **Not linked**: "No ad account linked", or "Own Meta connection, no ad account picked".
- Amber, **Connection problem**: "The client's Facebook connection has expired" or "The agency's Meta token isn't
  connected".

The header shows how many client accounts are linked, for example "4 of 9 client accounts linked".

## See one client's ads

Pick a client on the left. You see:

- **Ad accounts (<number>)**: the linked ad accounts with their ID, currency and connection (**Agency** or **Client's
  connection**).
- An account filter to show all ad accounts added up or just one.
- **Dashboard** tab: the client's full ads dashboard (spend, results, costs, the funnel, campaigns and ads) for the
  chosen dates, compared with the period before, plus the leads, sales and revenue recorded in the app for the same
  dates. Its view tabs **Campaigns**, **Ad sets**, **Ads** and **Creatives** break the numbers down and drill from a
  campaign into its ad sets and ads, next to the client's CRM leads, appointments, sales and revenue from each.
  **Funnel** follows the client's leads from the ads to booked, showed, each pipeline stage, won and paid, with the
  drop-off at each step. The view chips and **Customize** choose the KPI cards and table columns (and the client's
  custom formula metrics, such as money lost on no-shows), and saved views and custom metrics are the client account's
  own (see [Meta Ads](/help/meta-ads)).
- **Campaigns** tab: campaigns built in the app for this client, with **Status**, **Objective** and **Updated**. Click a
  campaign to open it in the client account.
- **Open in the account**: opens the client's own Meta Ads page.
- **New campaign**: opens the campaign builder in the client account. Campaigns are created in Meta paused; nothing
  spends until someone activates them.

Date ranges: **Today**, **Yesterday**, **This week**, **Last 7, 14, 30, 90 or 365 days** (ending yesterday), **This month**,
**Last month**, **Lifetime** and **Custom dates…**.

Amounts in different currencies are never added together: if a client's ad accounts use different currencies, each
currency gets its own section.

## Compare all clients

Click **All clients** at the top of the list. For the chosen dates you see:

**Totals:** **Amount spent** (one per currency) with results and cost per result, **Leads** (and how many came from
ads), **Sales** (orders and revenue, and how many came from ads) and **ROAS from ads** (with ROAS on all revenue).

**A row per client:** **Spent**, **Results**, **Leads from ads** (of all leads), **Cost per lead**, **Sales from ads**
(of all sales), **Revenue** and **ROAS from ads**. Click **Spent**, **Leads from ads**, **Sales from ads**, **Revenue**
or **ROAS from ads** to sort by that column (spend is the default). Click a client's name to open its dashboard with the
same dates.

Clients with no ad account linked are listed under the table. If Meta refuses an ad account (for example an expired
token or missing access), a warning lists it and it's left out.

**What "from ads" means:** spend and results come from Meta, using each client's own result settings. Leads, sales and
revenue are recorded in the app over the same India-time dates. A lead or sale counts as "from ads" when the visitor's
tracking shows they came from a Facebook or Instagram ad. ROAS compares revenue with spend in the orders' currency.

## How it connects

- [Meta Ads](/help/meta-ads): the client account's own Meta Ads page, settings, result settings and campaign builder.
- [Funnels and websites](/help/funnels-and-websites) and [Forms](/help/forms): where leads come from; tracking on
  pages is what marks a lead or sale as "from ads".
- [Payments](/help/payments): sales and revenue in the comparison.
- [Agency reports](/help/agency-reports): leads, bookings and sales for every client side by side.

## Use it from AI apps (MCP)

- `list_meta_clients`: your client accounts with their Meta Ads status (linked, not linked or connection problem) and
  every linked ad account with the connection it uses.
- `get_meta_agency_summary`: every client's Meta spend and results for a date range next to the leads, sales and revenue
  recorded in the app, with ROAS.
- `get_meta_ads_report`: one client's ads report (spend, results, ROAS, by day and campaign) with the app's own leads and
  sales for the same dates.
- `list_meta_ad_accounts`: the ad accounts linked to a client account, and the ones its connections can see.
- `list_meta_ads_views`, `create_meta_ads_view`, `update_meta_ads_view`, `pin_meta_ads_view`,
  `set_default_meta_ads_view`, `delete_meta_ads_view`: a client's saved dashboard views (KPI cards and table columns).
- `list_meta_ads_custom_metrics`, `create_meta_ads_custom_metric`, `update_meta_ads_custom_metric`,
  `delete_meta_ads_custom_metric`, `preview_meta_ads_custom_metric`: a client's custom formula metrics.
- `get_meta_ads_funnel`: a client's funnel from the ads to paid, with drop-offs.
- `list_agency_meta_ad_accounts`: the ad accounts your agency's connection can see.
- `link_client_meta_ad_account`, `unlink_client_meta_ad_account`: link one to a client account, or unlink it.
- `disconnect_agency_meta`: removes your agency's Meta connection. Connecting is done in the app.
- `disconnect_client_meta`: removes a client account's own Meta connection and unlinks the ad accounts read with it.

The last five (`list_agency_meta_ad_accounts`, `link_client_meta_ad_account`, `unlink_client_meta_ad_account`,
`disconnect_agency_meta`, `disconnect_client_meta`) need the same access as the page: the agency owner, or a role with **Connect Meta and link ad
accounts**.

## Troubleshooting

- **"Ask your agency owner for the Connect Meta permission."** Your role doesn't have **Connect Meta and link ad
  accounts**. Your agency owner can tick it on your role under **Roles**.
- **"This link has expired. Please try connecting again."** after Continue with Facebook. The sign-in took longer than
  10 minutes. Click **Continue with Facebook** again.
- **Amber "It lasts until…" note.** Your Facebook connection is about to run out. Click **Reconnect with Facebook**.
- **"Connect the agency's Meta token first."** You clicked **Link ad account** before connecting. Open **Connection**
  and save a token.
- **The ad account I want isn't in the list.** In Meta Business Settings, assign it to your system user (View
  performance). Then try again.
- **"Meta isn't connected yet"** on All clients. Connect the agency token, then link each client's ad account.
- **"Your agency's Meta token isn't connected, so only clients with their own Meta connection are shown."** Connect the
  agency token to see the rest.
- **"No ad account linked yet"** for a client. Link one with the button above, or have the client connect their own
  Meta in their Meta Ads settings.
- **ROAS shows a dash.** ROAS is only worked out when the orders and the ad account use the same currency, and there was
  spend in it.
