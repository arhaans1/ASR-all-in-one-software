# Built-in email (Amazon SES)

Clients' emails to their contacts (conversations, broadcasts, automations, booking and webinar
messages, course sign-in links) go out through Amazon SES on ASR's AWS account by default. A client
can switch to their own SMTP mailbox under **Conversations → Channels**. Platform emails
(invitations, Supabase sign-in) keep using Resend.

## How it works

- **Sender.** Without their own domain, an account sends as `<account-slug>@mail.asrmediapro.com`
  (`EMAIL_SHARED_DOMAIN`), with replies going to the reply-to address set under
  **Settings → Email sending** (`/s/<id>/settings/email`; the old Conversations → Channels → Email
  services link redirects there). With a verified domain it sends as, for example, `hello@theirclinic.in`.
- **First verification switches sending.** When a client account's domain is verified for the first
  time and the account isn't already sending from a verified domain of its own, it becomes the from
  domain (`app.set_sending_domain_status`), with the from address chosen earlier (it can be saved
  before the domain exists) or `hello@`. Later checks never switch it again, so an account that picks
  the shared address afterwards keeps it. Removing the domain, or SES failing it, falls back to the
  shared address. Automations, funnels, booking messages and broadcasts all use this sender.
- **Domains.** Adding a domain creates an SES identity with Easy DKIM, plus a custom MAIL FROM
  (`bounce.<domain>`). The page shows the 3 DKIM CNAMEs, the MAIL FROM MX and SPF records, and a
  DMARC record, each with a copy button. **Verify now** checks SES at once. The jobs tick checks
  pending domains every 10 minutes for 3 days, and verified ones daily.
- **Agency domains.** Under **Email sending** in the agency, the owner (`white_label.manage`) adds
  the agency's own domain (a subdomain such as `mail.youragency.com` is best), with the same DNS
  records and checks. Once it's verified, **Use for client accounts** makes it the shared domain:
  every client account without its own verified domain then sends as `<account-slug>@mail.youragency.com`
  instead of `@mail.asrmediapro.com`. A client account's own verified domain always wins. If the
  agency domain stops being verified, or is removed, sending falls back to the platform's domain.
  A domain lives in one place only (an agency or one client account), because SES has one identity
  per domain. Table `agency_sending_domains`; `app.email_sender` returns `shared_domain`.
- **Tenants (optional, `AWS_SES_TENANTS=on`).** Each client account sends through its own SES
  tenant, `sa-<account id>`, so AWS tracks its reputation on its own and can pause one account
  without stopping the others. On an account's first send the app creates its tenant (tagged with
  `sub_account_id` and `agency_id`) and associates the identity it sends from (its own domain, the
  agency's domain, or the shared domain's identity) and the configuration set; each new identity
  is associated the first time it's used. What's done is remembered in `email_settings.ses_tenant`
  / `ses_tenant_resources`, so normal sends make no extra SES calls. If tenant setup fails (a missing
  IAM permission, for example) or SES refuses the tenant, the email still goes out without one and
  the next send tries again. The identity associated is the one SES actually has: the sending domain if
  it is verified there, else its nearest verified parent (`mail.asrmediapro.com` sends with the
  `asrmediapro.com` identity), looked up with `GetEmailIdentity` only until it's associated.
  `AWS_SES_SHARED_IDENTITY` can still name the shared domain's identity directly. The AWS
  account id for the ARNs comes from `AWS_SES_ACCOUNT_ID`, or one STS `GetCallerIdentity` call.
- **Tags.** Every send carries the SES tags `sub_account_id`, `agency_id` and `kind`
  (transactional / marketing / test), and uses the configuration set in `AWS_SES_CONFIGURATION_SET`.
- **Events.** SES sends events to SNS, which posts them to `https://crm.asrmediapro.com/api/email/ses-events`.
  - Only messages signed by SNS for a topic listed in `AWS_SES_SNS_TOPIC_ARN` are accepted. The
    subscription confirmation is accepted automatically.
  - Delivery, Open and Click update the message and the day's counts. The first open and the first click are kept on
    the message (`messages.opened_at` / `clicked_at`; a click also counts as opened), so each email broadcast shows
    Sent / Delivered / Opened / Clicked / Bounced / Unsubscribed (`broadcastEmailStats`).
  - The same first open / first click starts "Email opened or link clicked" automations. Which email it was comes with
    it: the broadcast (and the template it started from), or the automation and its "Send email" step (and template),
    which the runner records on the message right after queueing it (`app.workflow_email_source`, 0326).
  - A hard bounce (including "on the account suppression list") or a complaint marks the contact's
    email as `bounced` / `complained`. Nothing is sent to that address again; a complaint also
    unsubscribes the contact.
- **Usage.** The `email_usage` table holds daily counts per account (sent, delivered, bounced,
  complained, opened, clicked). Agencies see the month under **Plan & usage**.
- **Billing from `email_usage`.** The plan's monthly email allowance (`packages/core/src/plans.ts`:
  Free 1,000, Starter 25,000, Pro 250,000, Unlimited) counts built-in sends across the agency's
  client accounts in the UTC month, from `email_usage.sent`. Emails through a client's own SMTP
  server don't count (they pay for that). The check runs when the email is sent
  (`app.email_sender` returns the plan, this month's agency and account counts and the cap); once
  the allowance is used up, built-in emails fail with "This month's built-in email allowance … is
  used up" until the 1st, and the agency can upgrade. Test emails from the settings page always go
  out. WhatsApp keeps its limit at queue time.
  - **Per-account caps.** Under **Plan & usage → Built-in email**, whoever manages client plans
    (`saas_plans.manage`) can set a monthly limit for each client account
    (`app.set_email_monthly_cap`), for example to match what that client pays.
  - **Reports.** The same table picks any of the last 6 months and downloads it as CSV
    (`/agency/<id>/usage/email-csv?month=YYYY-MM`) for invoicing clients. Platform admins see each
    agency's built-in emails this month against its allowance in **/admin**
    (`app.platform_email_usage`, counts only).
  - **Overage.** Charging for emails over the allowance isn't built: it needs a price per 1,000
    emails, which is Arhaan's decision. The counts are ready for it.
- **Compliance.** Broadcasts and automation emails get the business name, postal address and
  unsubscribe link at the bottom, plus `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
  headers. One-click unsubscribe (`POST /api/unsubscribe/<token>`) takes effect immediately.
- **Auto-pause.** If an account's 30-day bounce rate goes over 2% or its complaint rate over 0.1%
  (counted from 200 sends, and only since the last resume), built-in sending pauses and the agency
  owner gets an email. Agency staff resume it from **Plan & usage**. The account's own SMTP, if
  connected, keeps working.
- **Safety switch.** Automatic sending through SES only happens once `AWS_SES_CONFIGURATION_SET` is
  set, because bounce and complaint handling depends on events. Admins can still send test emails
  before that.

## One-time AWS setup (console, region ap-south-1)

1. **SNS → Topics → Create topic.** Type: Standard. Name: `ses-events`. Copy the topic ARN.
2. **SES → Configuration sets → Create set.** Name: `asr-crm`.
   - Open it → **Event destinations → Add destination**.
   - Event types: Sends, Rejects, Deliveries, Hard bounces, Complaints, Opens, Clicks, Rendering failures.
   - Destination: Amazon SNS → the `ses-events` topic.
   - Open and click tracking use SES's default tracking domain. A custom one is optional.
3. **SNS → the topic → Create subscription.** Protocol: HTTPS. Endpoint:
   `https://crm.asrmediapro.com/api/email/ses-events`. Leave "raw message delivery" off.
4. **Vercel (Production, plus Preview if wanted):**
   - `AWS_SES_CONFIGURATION_SET=asr-crm`
   - `AWS_SES_SNS_TOPIC_ARN=<topic ARN>`
   - Optional: `EMAIL_SHARED_DOMAIN` (default `mail.asrmediapro.com`).

   Redeploy. Set the topic ARN **before** creating the subscription in step 3, or click
   "Request confirmation" on the subscription afterwards. The app confirms it automatically.
5. **Recommended DNS for asrmediapro.com:** a DMARC record (`_dmarc.asrmediapro.com TXT "v=DMARC1; p=none;"`)
   and, optionally, a custom MAIL FROM for `mail.asrmediapro.com`.

The IAM user behind `AWS_SES_ACCESS_KEY_ID` needs the SES v2 permissions `ses:SendEmail`,
`ses:CreateEmailIdentity`, `ses:GetEmailIdentity`, `ses:DeleteEmailIdentity` and
`ses:PutEmailIdentityMailFromAttributes`. With tenants on, also `ses:CreateTenant`,
`ses:CreateTenantResourceAssociation`, `ses:GetTenant` and `ses:TagResource` (and, to clean up by
hand, `ses:DeleteTenantResourceAssociation`, `ses:DeleteTenant`). `sts:GetCallerIdentity` needs no
permission.

## Receiving replies (SES inbound, like GHL's LC Email)

Replies to built-in emails come back into the contact's conversation with no client mailbox. This is the default reply path for built-in email once it is set up. A client can turn it off under **Email sending → Replies**; replies then go to their reply-to address (for example a mailbox read over IMAP, see `docs/CONVERSATIONS.md`).

### How it works

- **The reply address:** every built-in email carries a `Reply-To` on the receiving domain, `SES_INBOUND_DOMAIN`.
  - An email to a contact gets `c<contact id>.<signature>@reply.mail.asrmediapro.com`.
  - Any other email gets `a<account id>.<signature>@…`.
  - The 12-character signature is an HMAC with a key derived from `APP_ENCRYPTION_KEY`, so nobody can make up an address for another contact or account (`packages/core/src/ses-inbound.ts`).
- **The path:** SES receives the reply (MX record + receipt rule), scans it for spam and viruses, then posts it to SNS, which calls **`POST /api/email/inbound`**.
- **The webhook:**
  - It accepts only SNS-signed messages from a topic in `AWS_SES_INBOUND_TOPIC_ARN`, and confirms the subscription automatically.
  - It drops virus FAIL, spam FAIL, and DMARC FAIL when the sender's policy is reject or quarantine.
  - It skips auto-replies and newsletters.
  - It parses the MIME, cuts quoted history, and saves files to the private `attachments` bucket.
- **Where a reply goes:**
  - A contact's address goes straight into that contact's thread.
  - The account address threads by `In-Reply-To` / `References`. These match the Message-IDs of app emails, including SES's `<id@…amazonses.com>`. Otherwise it matches the sender by email. Unknown senders become contacts only when **Add unknown senders as contacts** is on.
  - The same email is never stored twice, even when SNS delivers it again.
- **Forward a copy:** optional, per account. The reply is resent to a real inbox from `replies@<shared domain>`, with Reply-To set to the original sender. It counts as one built-in email.
- **Server-only functions** (`app_service`):
  - `app.record_ses_inbound`
  - `app.set_ses_inbound_files`
  - `app.email_reply_target`: the recipient's contact and whether the account brings replies back this way.

### DNS (where mail.asrmediapro.com is managed)

| Type | Name | Priority | Value |
|---|---|---|---|
| MX | `reply.mail.asrmediapro.com` | 10 | `inbound-smtp.<receiving region>.amazonaws.com` |

Use a region that supports SES email receiving. Check *Email receiving endpoints* in the [SES endpoints list](https://docs.aws.amazon.com/general/latest/gr/ses.html). If ap-south-1 isn't listed, use us-east-1 for receiving only; sending stays in ap-south-1.

### AWS (console, in the receiving region)

1. **SES → Identities:** verify the domain `reply.mail.asrmediapro.com` in the receiving region. Easy DKIM is fine; receiving only needs the domain verified there.
2. **SNS:** create a topic, for example `asr-inbound`. Add an HTTPS subscription to `https://crm.asrmediapro.com/api/email/inbound`. It confirms itself once the app has the topic ARN.
3. **SES → Email receiving → Rule sets:** create and activate a rule set, then add a rule:
   - Recipient condition: `reply.mail.asrmediapro.com`.
   - Spam and virus scanning: **on**.
   - Action, either:
     - **SNS** (simplest; no S3): topic `asr-inbound`, encoding **Base64**. Emails over 150 KB bounce with this action.
     - **S3 + SNS** (any size up to 10 MB): bucket for example `asr-inbound-replies`, object prefix `replies/`, with SNS topic `asr-inbound` on the same action. Add a lifecycle rule on the bucket to delete objects after 7 days. The app's AWS keys need `s3:GetObject` on that bucket.
4. **Vercel env (Production):**
   - `SES_INBOUND_DOMAIN=reply.mail.asrmediapro.com`
   - `AWS_SES_INBOUND_TOPIC_ARN=<topic ARN>`
   - `AWS_SES_INBOUND_REGION=<receiving region>`, only needed for the S3 action when it differs from `AWS_SES_REGION`.

Until `SES_INBOUND_DOMAIN` is set, nothing changes: built-in emails use the account's reply-to address as before.

**Cost:** SES receiving is $0.10 per 1,000 emails, plus $0.09 per 1,000 chunks of 256 KB. SNS HTTPS deliveries and short-lived S3 storage are within free-tier levels at our volume.

### Replies on the client's own domain (`reply.<domain>`)

An agency or client account that sends from its own domain can also get replies back on it. In the domain's card
(Settings → Email sending, or Agency → Email sending) **Receive replies at reply.<domain>** (MCP: `set_email_domain_replies`,
`set_agency_email_domain_replies`) does this:

1. The app adds the identity `reply.<domain>` to Amazon SES in the receiving region (`AWS_SES_INBOUND_REGION`, else
   `AWS_SES_REGION`) with Easy DKIM, and shows its records under **Replies**: an MX on `reply.<domain>` with priority 10 and
   value `inbound-smtp.<region>.amazonaws.com`, and 3 DKIM CNAMEs `<token>._domainkey.reply.<domain>`. The domain's own MX
   records (its normal mailbox) don't change.
2. "Verify now" and the jobs tick (every 10 minutes while pending, then daily; `app.reply_domains_to_check`) mark it
   verified once SES reports DKIM success and a DNS lookup shows the MX pointing at SES receiving.
3. Once verified, built-in emails sent from that domain (or, for an agency domain, from its client accounts using it)
   carry the signed Reply-To on `reply.<domain>` instead of `SES_INBOUND_DOMAIN` (`app.email_reply_domain`). The
   address is signed the same way (`c<contact>.<hmac>@reply.<domain>`), so a reply lands in that account's
   Conversations.
4. On receipt, a signed address on a `reply.*` domain is accepted only when that domain belongs to the account (or its
   agency) the address points at (`app.reply_domain_allowed`); anything else is dropped, like an unsigned address.

Turning replies off, or removing the domain, deletes the `reply.<domain>` identity from SES; replies go to the
platform's receiving domain again. The button only appears when `SES_INBOUND_DOMAIN` is set.

**One-time console step:** SES receipt rules only take mail for the recipients in their condition. For client reply
domains, edit the active rule's recipient condition so it matches them: either remove the recipient condition (the rule
then takes mail for every domain verified for receiving in the region, which the app filters as above) or add each
`reply.<domain>`. Removing it is simplest; the app drops anything that isn't a signed address for the right account.
