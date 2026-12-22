---
title: Email sending (agency domains and limits)
summary: Send your clients' built-in email and your people's sign-in emails from your own agency domain instead of the platform's, set monthly email limits per client account, and resume sending after an automatic pause.
area: email
position: 150
---

Client accounts send email to their contacts (conversations, broadcasts, automations, booking and webinar messages)
through the app's built-in email service. As an agency you control two things:

- **Which domain it's sent from**, on **Email sending** in the agency menu (`/agency/<your agency>/email`). By default
  a client account without its own domain sends from an address on the platform's shared domain. Verify your own domain
  and every such client sends from your brand instead.
- **How much each client account sends**, on **Plan & usage** (`/agency/<your agency>/usage`): monthly limits per
  account, sending stats, automatic pauses and a CSV for invoicing clients.

## Who can use it

- **Email sending** is in the menu only for the **agency owner**. Adding, verifying, using and removing domains needs the
  **White-label branding and domains** permission (agency owners by default). Others see "Only the agency owner can add
  or change sending domains."
- The **Built-in email** table on **Plan & usage** is visible to everyone on your agency team.
- Setting a client's **Monthly limit** needs the **Client plans** permission (agency owners and admins by default).
- Anyone on your agency team can click **Resume** on a paused account.

## How sending addresses work

- A client account **without its own domain** sends from an alias on the shared domain, such as
  `smile-dental-1a2b3c@<shared domain>`. Replies go to the client's own reply-to address (or come back into the app's
  conversations, if that's set up for the account).
- The shared domain is the platform's, unless you've verified your own domain and chosen **Use for client accounts**.
  The badge at the top of **Email sending** shows which: **Platform domain** or **Your domain**.
- A client account that **verifies its own domain** always sends from that instead (for example `hello@theirclinic.in`).
  Clients set that up in their own email settings. See [Email channels](/help/email-channels).
- If your domain stops being verified, or you remove it, client accounts fall back to the platform's domain.

A domain can only be added in one place: either your agency or one client account.

## Add and verify your domain

A subdomain such as `mail.youragency.com` is best, so it doesn't affect your main email.

1. Go to **Email sending**.
2. Under **Your sending domains**, type the domain in **Add a domain** and click **Add domain**.
   "Domain added. Now add the DNS records below."
3. The domain shows with **Waiting for DNS** and a table of DNS records: **For**, **Type**, **Name / host**,
   **Priority** (MX records only) and **Value**, with copy buttons. Records marked "recommended" are optional but help delivery.
4. Add each record at your domain's DNS provider. Some providers add your domain to the name automatically: then enter
   only the part before `.<your domain>`. If you already have an SPF or DMARC record, keep it and don't add a second
   one.
5. Back in the app, click **Verify now**.

If it's verified you see "<domain> is verified. Use it for your client accounts below." Otherwise: "Not verified yet. DNS
changes can take a few minutes to a few hours; we keep checking." The app checks pending domains on its own, so you can
come back later. A **MAIL FROM ready** badge shows when the bounce-handling records are also in place; the DNS table
stays visible until then.

## Use your domain for client accounts

1. Once the domain shows **Verified**, click **Use for client accounts**.
2. "Client accounts now send from this domain." The domain gets a **Used by client accounts** badge.

From then on every client account without its own verified domain sends from an alias on your domain.

To go back to the platform's domain, click **Stop using for clients**. To delete the domain, click **Remove** and
confirm. If it was in use, client accounts send from the platform's shared domain again.

## Branded sign-in emails

Sign-in links, sign-in codes, invitations and password resets for the people in your agency team and your client
accounts carry your agency's name, logo and colour instead of the platform's, once you've added a logo (in
[Agency settings](/help/agency-settings-and-white-label)) or verified a domain here and clicked **Use for client
accounts**. With that domain in use they come from `noreply@<your domain>`; without it, from the platform's address with
your agency's name as the sender.

- Someone who works in more than one agency gets the platform's look, since the email can't tell which agency is meant.
- Someone who signs in on your own app address (like app.youragency.com) always gets your brand.
- The **Sign-in emails** card on **Email sending** shows the look and the From address in use now. Click **Send me a
  test** to get a sample sign-in email at your own address (its link doesn't work). It looks exactly like the ones your
  people get: your name, logo and colour, from your domain once it's in use, otherwise from the platform's address.
  "Sent to <your email> from <address>."
- If the card says "Not switched on for the platform yet", sign-in emails still use the platform's default sender until
  the platform team turns branded sign-in emails on.

## Built-in email per client account

On **Plan & usage**, the **Built-in email** card shows, for each client account and month:

- **Sent**, **Delivered**, **Opened**.
- **Bounce rate** and **Complaint rate** (shown in red above 2% and 0.1%).
- **Monthly limit** and **Status** (**Active** or **Paused**, with the reason).

Pick any of the last 6 months at the top of the card. Click **Download CSV** for that month's counts per account (sent,
delivered, bounced, complained, opened, clicked and the monthly limit, with a total), for example to invoice clients for
email.

### Set a monthly limit for a client account

1. In the **Monthly limit** column, type a number (or leave it empty for no limit).
2. Click **Save**. "Monthly email limit saved." (or "Monthly email limit removed.")

When an account reaches its limit, its built-in email stops until the 1st of next month, and the table shows "Reached:
built-in email stops until next month." The client sees: "This account's monthly email limit (<number>), set by your
agency, is reached." Use this, for example, to match what each client pays you.

### Your plan's email allowance

Built-in emails from all your client accounts count toward your agency plan's monthly allowance (Free 1,000, Starter
25,000, Pro 2,50,000, Unlimited). Emails a client sends through their own mail server don't count. Once the allowance is
used up, built-in emails fail until the 1st with "This month's built-in email allowance (<number> on the <plan> plan) is
used up. Your agency can upgrade, or send through your own email account." See [Plan and usage](/help/plan-and-usage).

### Automatic pauses

To protect everyone's delivery, a client account's built-in sending pauses on its own if, over the last 30 days, its
bounce rate goes above 2% or its spam complaint rate goes above 0.1% (counted once it has sent at least 200 emails since
the last resume). The agency owner gets an email.

While paused, the account shows **Paused** with the reason. If the client has connected their own mail server, that
keeps working.

**To resume:** first find out why (an old or bought list, for example), clean the list, then click **Resume** next to
the account. "Sending resumed."

## How it connects

- [Email channels](/help/email-channels): a client account's own domain, own mail server and reply settings.
- [Broadcasts](/help/broadcasts) and [Automations](/help/automations): the main sources of email volume.
- [Plan and usage](/help/plan-and-usage): your plan's email allowance.
- [Agency settings and white-label](/help/agency-settings-and-white-label): your brand on the app itself.

## Troubleshooting

- **"Enter a domain like yourclinic.in"** The domain isn't valid. Type just the domain, without `https://` or a path.
- **"That domain belongs to the platform. Use your own domain."** Use a domain you own.
- **"That domain has already been added (here or in a client account)."** Remove it from the other place first.
- **"Only the agency owner can change sending domains."** Ask your agency owner.
- **"Pick a verified domain."** Only verified domains can be used for client accounts. Add the DNS records and click
  **Verify now**.
- **"The built-in email service isn't set up yet."** or "The built-in email service is still being switched on." The
  platform team is still setting up email. You can add domains, but sending and verifying may have to wait.
- **The domain stays on Waiting for DNS.** Check each record's name and value. Some DNS providers add the domain to the
  name for you. DNS changes can take a few hours.
- **Sign-in emails still come from the platform's address.** Check that your domain shows **Verified** and **Used by
  client accounts**. If the email service can't send from your domain yet, sign-in emails go out from the platform's
  address with your agency's name, so people can still sign in.
- **"Enter a whole number, or leave it empty for no limit."** or **"Enter a number above 0, or leave it empty for no
  limit"** Type a whole number above 0 for the monthly limit.
- **"Only people who manage client plans can set email limits."** Ask someone with the Client plans permission.
