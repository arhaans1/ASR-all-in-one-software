# Built-in email (Amazon SES)

Clients' emails to their contacts (conversations, broadcasts, automations, booking and webinar
messages, course sign-in links) go out through Amazon SES on ASR's AWS account by default. A client
can switch to their own SMTP mailbox under **Conversations → Channels**. Platform emails
(invitations, Supabase sign-in) keep using Resend.

## How it works

- **Sender.** Without their own domain, an account sends as `<account-slug>@mail.asrmediapro.com`
  (`EMAIL_SHARED_DOMAIN`), with replies going to the reply-to address set under
  **Conversations → Channels → Email services**. With a verified domain it sends as, for example,
  `hello@theirclinic.in`.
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
  the next send tries again. The shared domain's SES identity is `EMAIL_SHARED_DOMAIN` itself unless
  `AWS_SES_SHARED_IDENTITY` names the verified parent (for example `asrmediapro.com`). The AWS
  account id for the ARNs comes from `AWS_SES_ACCOUNT_ID`, or one STS `GetCallerIdentity` call.
- **Tags.** Every send carries the SES tags `sub_account_id`, `agency_id` and `kind`
  (transactional / marketing / test), and uses the configuration set in `AWS_SES_CONFIGURATION_SET`.
- **Events.** SES sends events to SNS, which posts them to `https://crm.asrmediapro.com/api/email/ses-events`.
  - Only messages signed by SNS for a topic listed in `AWS_SES_SNS_TOPIC_ARN` are accepted. The
    subscription confirmation is accepted automatically.
  - Delivery, Open and Click update the message and the day's counts.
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
