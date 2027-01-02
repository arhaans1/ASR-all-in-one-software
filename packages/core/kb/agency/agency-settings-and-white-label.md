---
title: Agency settings and white-label
summary: Put your agency's name, colour and logo on the app, run it on your own address (like app.youragency.com) with your own sign-in page, add links to your clients' menus, and set onboarding details and email checking on forms.
area: white_label
position: 160
---

The app can carry your agency's brand instead of the platform's. Your team and your clients see your name, colour and
logo on every screen, and with a custom app domain they sign in on your own address with your own sign-in page. You set
all of this in **Settings** in the agency menu (`/agency/<your agency>/settings`).

## Who can use it

**Settings** is in the menu for the **agency owner**. **Agency admins** see it too, with only the **WhatsApp OTP**,
**Meeting notetaker** and **AI answer check by subaccount** cards on it. Managers and staff don't see it, unless their role
has **AI settings and keys**: then they see the AI answer check card.

- Brand, logo, client onboarding, menu links and the custom app domain: agency owners. Others get "Only agency owners
  can change these settings."
- **Email checking on forms**: also needs the **Invite and change agency staff** permission (agency owners have it).

Sending client email from your own domain is on a separate page: see [Email sending](/help/agency-email-sending).

## Where your brand shows

- **Your name, colour and logo** appear on every screen of the agency and of every client account: the menu, buttons and
  links use your colour, and your logo is at the top of the sidebar.
- People who only work in a client account (the client's own team) see their own role under the account name, not your
  agency's name.
- With a live **custom app domain**:
  - the sign-in page on that address shows your name, logo and colour;
  - invitations from your agency (to your team, client teams and new client owners) link to your address and carry your
    name, logo and colour;
  - sign-in emails (sign-in links, password resets) started on your address carry your brand, with no mention of the
    platform (once the platform team has switched branded sign-in emails on). People in your team and client accounts
    get your brand on sign-in emails anywhere once you've added a logo or a sending domain: see
    [Email sending](/help/agency-email-sending).

## Change your name and colour

1. Go to **Settings**.
2. Under **Brand**, change **Agency name** (2 to 100 characters).
3. Under **Brand colour**, click one of the swatches, pick any colour with the colour picker, or type a hex code such as
   `#2563EB`. **Button preview** shows how buttons will look.
4. Click **Save changes**.

The change shows everywhere straight away.

## Upload your logo

1. Under **Logo**, choose a file: PNG, JPG or WebP, up to 1 MB. A square or wide logo on a transparent background works
   best.
2. Click **Upload**. "Logo updated."

To go back to no logo, click **Remove logo**.

### Dark-mode logo for emails

Emails (sign-in emails and the app's own emails) show your logo on its own small rounded panel, part of the image
itself: white behind a dark logo, dark grey behind a light one. So it stays readable when the person's phone or mail app
is in dark mode, Gmail included. Mail apps that support dark mode (like Apple Mail) show a dark-mode version instead: a
copy made automatically (black text turned white), or your own if you add one under **Dark-mode logo** and click
**Upload dark-mode logo**. **How your logo looks in emails** previews all three. The app's own screens keep using your
normal logo.

## Run the app on your own address (custom app domain)

Use a subdomain you own, such as `app.youragency.com`.

1. Under **Custom app domain**, type it in **Domain** and click **Connect**. "app.youragency.com saved. Now add the DNS
   record shown."
2. The domain shows **Waiting for DNS** with the record to add (**Type**, **Name** and **Value**).
3. Add that record at your domain registrar or DNS provider.
4. Click **Check now**. Once the record is in place, the badge changes to **Live**: "Connected. The app now runs at
   https://app.youragency.com." HTTPS is set up automatically once DNS is in place; changes can take up to an hour.

Good to know:

- Email and password sign-in work on your domain straight away. Signing in with an email link or with Google on your
  domain needs the platform team to allow your domain once, so ask them after it's live.
- Sessions are per address: people sign in again the first time they use your domain.
- On some setups the page says to "ask ASR to add the domain on the hosting side". In that case, add the DNS record and
  contact the platform team.

**Change or remove it:** type a new domain and click **Change**, or click **Remove** and confirm. After removing, your
team and clients sign in on the usual address again, and links to your domain stop working.

The badge shows **Live**, **Waiting for DNS** or **Problem** (with the reason underneath).

## Send WhatsApp sign-in codes from your own number

Codes that people use to sign in with WhatsApp can come from your own WhatsApp Business number instead of the platform's:
on your own app domain, and in all your client accounts' community and course portals. WhatsApp bills them to your
account. Agency owners and admins can set this up.

1. Go to **Settings** and find **WhatsApp OTP**.
2. Connect a number in one of these ways:
   - **Connect with Facebook**, when it's shown. It works on the platform's own address, not on your custom domain.
   - **Use a client account's WhatsApp number**: pick one that's already connected with the WhatsApp API.
   - **Connect with your own Meta app's details**: the WhatsApp Business Account ID, the phone number ID and a permanent
     access token, from Meta → your app → WhatsApp → API Setup. The token is stored encrypted and never shown again.
3. Click **Submit template to Meta**. WhatsApp only sends codes with an approved template; most are approved within minutes.
4. The template shows **Approved** once Meta accepts it. Click **Refresh status** to check straight away.
5. Under **Send a test code**, type your number and click **Send test OTP**.

Until the template is approved, or if your number can't send, codes come from the platform's number. People who also work
with another agency always get theirs from the platform's number. **Disconnect and use the platform default** goes back
to the platform's number.

A number that's also used in the WhatsApp Business app can't be used: every code would show on that phone.

## Add links to your clients' menus

Menu links put your own links in client accounts' sidebars, under **Links**: a monthly report, your help desk, a booking
page. You can have up to 20.

1. Under **Menu links**, click **Add link**.
2. Fill in:
   - **Name in the menu** (up to 40 characters), for example "Monthly report".
   - **Link**: a full `https://` address. Add `{{account.id}}` or `{{account.name}}` and each client account opens its
     own page, for example a report filtered to that client.
   - **Opens**: **In a new tab**, or **Inside the app** (the page shows inside the client's app). Some sites (Google,
     Facebook and others) don't allow being shown inside another app; use a new tab for those.
   - **Show in**: **All client accounts, including new ones**, or **Only these accounts** (tick them).
3. Click **Add link**. "Link added to the menu."

Each link shows its name, **Inside the app** or **New tab**, its address, and which accounts it's in. Use the arrows to
change the order, the pencil to edit, and the bin to remove it from every client account's menu.

Everyone in those client accounts sees the link. A client never sees links meant only for other clients.

## Client onboarding settings

These appear in the onboarding steps your clients see on their project page.

- **Meta Business ID**: your Meta Business portfolio ID (a number, for example 510878439923195). Clients add it as a
  partner to give you access to their ads.
- **Welcome video**: a YouTube, Loom, Vimeo or Drive link (`https://`).

Click **Save**. See [Client onboarding and projects](/help/client-onboarding-and-projects) and [Client
delivery](/help/client-delivery).

## Email checking on forms (optional)

Forms with lead validation already block typos, throwaway addresses and domains that can't receive mail, for free. A
paid checker also asks whether the mailbox itself exists. Each check is billed to your own ZeroBounce or NeverBounce
account.

1. Under **Email checking on forms**, pick the **Service**: **ZeroBounce** or **NeverBounce**.
2. Paste your **API key**. Once saved, the field shows "Saved, ending <last 4 characters>"; leave it empty to keep the
   saved key.
3. Tick **Check mailboxes when forms are submitted**.
4. Click **Save**.

If the service is down or out of credits, submissions still go through with the free checks. See [Forms](/help/forms).

## Phone verification on forms (optional)

Forms with lead validation already refuse mistyped and junk phone numbers, for free. Twilio Lookup also says what kind
of line a number is, so virtual and burner numbers can be turned away. Each lookup is billed to your own Twilio account.

1. Under **Phone verification (Twilio Lookup v2)**, paste your **Twilio Account SID** and **Twilio Auth Token** (both are
   on the home page of the Twilio Console). Once saved, each field shows "Saved, ending <last 4 characters>"; leave it
   empty to keep the saved one.
2. Tick **Check phone numbers when forms are submitted**.
3. Choose which numbers to block: **Block virtual / burner VoIP numbers** (on by default), **Block fixed VoIP numbers** and
   **Block landlines**. Toll-free, premium-rate, pager and voicemail numbers are always blocked.
4. Click **Save**.
5. Under **Test a number**, type a number and click **Test number** to see its line type, its carrier and whether your
   forms would accept it. Each test costs one lookup.

If Twilio is down, out of credit or can't tell the line type, submissions still go through with the free checks.

## Paid checks by subaccount

Under **Paid checks by subaccount**, choose which subaccounts use your paid email and phone checks.

1. For **Email checking runs on** and **Phone verification runs on**, pick **Selected subaccounts** or **All subaccounts,
   new ones too**.
2. With **Selected subaccounts**, switch each check on or off per subaccount. **All** and **None** switch every listed one.
3. Click **Save**.

At first only your own workspace is on; client subaccounts, new ones too, are off until you switch them on. The free checks
run on every form with lead validation on, whatever you pick here. The check itself must also be on in its card above, and
the form's own switch under **Lead quality** too.

## AI answer check by subaccount

AI can read form answers and let only genuine, qualified leads through (see [Forms](/help/forms)). Under **AI answer check by subaccount**, choose **Selected subaccounts** and switch on the ones that may use it, or **All subaccounts, new ones too**. Clients start switched off. Agency owners, agency admins and anyone whose role has **AI settings and keys** see this card; **AI settings → AI answer check** opens it too.

- ASR has to turn it on for your agency first. If it isn't, the card says so: ask support.
- It always runs on the subaccount's own AI key, or yours where you share it with them.
- Each form also has its own switch. While a subaccount is off, its leads go through without a check.

## Meeting notetaker by account

The notetaker joins Google Meet calls, records them, and writes up a transcript and summary. It's off for every account until
you switch it on, new accounts too.

1. Go to **Agency settings → Meeting notetaker**.
2. Switch on the accounts that can use it. Your own workspace's switch also covers meetings you schedule with clients in the
   Client Hub.
3. Click **Save**.

If it says the notetaker isn't turned on for your agency, ask support to turn it on first. Switching an account off stops
recordings going on now and cancels planned ones; recordings already made stay. Agency owners and admins who manage the team
can change this.

## How it connects

- [Email sending](/help/agency-email-sending): send clients' emails from your own domain.
- [Client accounts](/help/client-accounts) and [Agency team and roles](/help/agency-team-and-roles): invitations use
  your custom app domain once it's live.
- [Plans and features](/help/plans-and-features): what each client account can see.

## Use it from AI apps (MCP)

- `get_agency_settings`: your agency's name, colour, logo, dark-mode logo and onboarding details.
- `set_agency_logo`: set or remove the agency logo (`variant` `light`, the default) or the dark-mode logo for emails
  (`variant` `dark`) from an https image link; `null` removes it. Agency owners only.
- `list_menu_links`: your custom menu links in menu order. The menu link tools take your agency id or the id of any of your client accounts.
- `save_menu_link`: adds a menu link (up to 20) or changes one. Agency owners only.
- `move_menu_link`: moves a menu link up or down.
- `delete_menu_link`: removes a menu link from every client account.
- `set_app_domain`, `check_app_domain`, `remove_app_domain`: run the app on your own domain, check its DNS, or remove
  it. Agency owners only.
- `get_mailbox_checker`, `set_mailbox_checker`: the mailbox checker for form leads (provider, on or off). The API key is
  added in the app only.
- `get_phone_checker`, `set_phone_checker`, `test_phone_checker`: Twilio phone verification for form leads (on or off,
  which numbers to block, and testing one number, which costs a lookup). The Twilio account is added in the app only.
- `get_lead_check_accounts`, `set_lead_check_accounts`: which subaccounts use the paid email and phone checks. Agency owners
  and admins.

## Troubleshooting

- **The WhatsApp code template was rejected.** The card shows Meta's reason. Click **Submit template to Meta** again to send
  a new one.
- **WhatsApp OTP shows "Last problem".** That's what Meta answered when your number last tried to send. Payment problems are
  fixed in Meta Business settings; for an expired token, connect the number again.
- **"Only agency owners can change these settings."** Ask your agency owner.
- **"Agency name is too short"** Use at least 2 characters.
- **"Pick a colour like #2563eb"** Type a 6-digit hex code starting with `#`, or click a swatch.
- **"The logo must be 1 MB or smaller."**, **"Use a PNG, JPG or WebP image."** or **"That file doesn't look like a valid
  image."** Export the logo again as a PNG, JPG or WebP under 1 MB.
- **"That doesn't look like a domain. Use something like offers.yourclinic.com"** or **"Use a domain name, not an IP
  address."** Type just the domain, such as `app.youragency.com`.
- **"That's this app's own address. Use a domain of yours, like app.youragency.com."** Use a domain you own.
- **"That domain is already in use."** It's set up for another agency or as a client's page domain. Use another
  subdomain.
- **The domain stays on Waiting for DNS.** Check the record's type, name and value at your DNS provider. Some providers
  add your domain to the name automatically. Allow up to an hour.
- **Google or email-link sign-in doesn't work on my domain.** Ask the platform team to allow your domain for sign-in.
- **"Use a full https:// link"** Menu links must start with `https://`.
- **"Keep the name to 40 characters"** Shorten the menu name.
- **"Pick at least one client account, or show it in all of them"** Tick at least one account, or choose all.
- **A menu link opened inside the app says the site can't be shown.** That site doesn't allow being shown inside
  another app. Edit the link and pick **In a new tab**.
- **"A Meta Business ID is a number, e.g. 510878439923195"** Copy the ID from Meta Business Settings.
- **"Paste the full API key."** The key you pasted is too short.
