# Working in this repository

Read `docs/ARCHITECTURE.md` before larger changes. Keep costs low: prefer free tiers and
designs where usage (AI, sending) is billed to the client.

## Rules that protect tenant data
- All user-facing database access goes through `asUser(fn)` (web) / `withUser(db, claims, fn)`
  (`@asr/db`). Row-level security must apply. Never query with a superuser/service connection
  in a request path.
- Every tenant-owned table has `agency_id` and `sub_account_id`, a composite foreign key to
  `sub_accounts(id, agency_id)`, RLS enabled with policies, an `audit` trigger, an
  `set_updated_at` trigger if it has `updated_at`, and tests in `packages/db/test/rls.test.ts`.
- Module permissions use the keys in `packages/core/src/modules.ts`; the same strings appear in
  the RLS policies (`app.has_module(sub_account_id, '<key>')`).
- Roles and permissions: the catalog is `packages/core/src/permissions-catalog.ts` (seeded into
  `permissions` / `roles`); check access with `app.can(sub_account_id, '<module>.<action>')` and
  `app.in_scope(...)`. Never add a second role list or helper. See `docs/HIERARCHY.md`.
- Claims passed to `withUser` must come from a verified Supabase token (`auth.getClaims()`), or, for
  the MCP endpoint only, from an access key resolved by `app.resolve_api_token()` (`resolveApiToken`) or an
  OAuth access token resolved by `app.oauth_resolve_token()` (`resolveOAuthToken`). "Log in as" is the one
  exception: the verified user's live session from `app.resolve_impersonation()` swaps `sub` for the person
  being viewed and adds `imp` (the session id), which `withUser` re-checks with `app.assert_impersonation()`.
- Platform staff have no blanket access to tenant data: only through an agency's support grant
  (`app.platform_access` / `app.platform_sub_access`). Never add `OR app.is_platform_admin()` to a tenant policy.
  The one exception is the platform owner, who can open any agency or client account at any time with
  `app.owner_open()`. That creates a 4-hour `support_grants` row of kind `owner_visit`, logged with the owner as the
  actor, so it still goes through the same helpers.
- Support and help-center tables (`kb_*`, and later `support_*`; docs/SUPPORT.md) are platform records shared with the
  customer, not tenant data: their policies may use `app.is_support_staff()` (platform_admins with role owner, admin or
  support). That gives staff those rows only; anything else in an account still needs a support grant.
- Files in Storage are read and written with the signed-in person's Supabase session (storage RLS applies);
  `SUPABASE_SECRET_KEY` is used only by background jobs without a user (incoming email attachments, incoming WhatsApp files (`packages/core/src/inbound-media.ts`), images the AI generator runner saves to the `media` bucket), for the MCP endpoint's `upload_media` and `upload_library_file` (no Supabase session either): only after `app.library_can` (the media and library buckets' insert rule) passes for the person, images (15 MB), videos (50 MB) and documents (PDF, DOCX, PPTX, PPT, XLSX, 50 MB, no macros) checked by their bytes, from public https links (re-checked on every redirect) or base64, under `media/<account>/<folder>/` or the private `library/<account>/docs/`, the library row added as the person (RLS) and the file removed again if that's refused, and `get_library_file`'s 10-minute signed link only after the person's own read of the row passed RLS (`packages/core/src/media-import.ts`, `apps/web/src/lib/mcp/tools-library.ts`), for the jobs tick's purge of files left by deleted agencies and client accounts (`purgeOrphanFiles` in `packages/core/src/account-lifecycle.ts`: only files whose first folder is an id that is no longer a client account or agency, listed by `app.orphan_storage_files`), and for portal members' community images (they have no Supabase session): stored only after the signed student session is checked, images only, up to 5 MB, re-encoded, under `media/<account>/community/`, and removed again once RLS (or the member's own delete) removed the post or image (`packages/core/src/community-images.ts`).
- Docs' kept Word files (`docs` bucket, docs/DOCS.md "Import and export") are uploaded and removed with the person's Supabase session in the app; the MCP endpoint's `import_docx` stores the file (and its images, in the `doc-images` bucket, as do `create_doc` / `update_doc` for `data:` images in the content) with `SUPABASE_SECRET_KEY` only after `app.can(sub, 'docs.edit')` (the buckets' insert rule) passed for the person, the doc created or saved as the person (RLS) and the files removed again if that's refused, and `delete_doc` with `forever` removes the file and the doc's images the same way after the person's own delete went through (`packages/core/src/doc-import.ts`, `doc-images.ts`).
- Public (signed-out) reads use `withAnon` and go only through SECURITY DEFINER functions granted
  to `anon` (currently `get_published_page`, `page_slug_redirect` (old page addresses → 308), `page_ab_variant` (a visitor's version in a page's A/B test, recorded once per visitor), `resolve_api_token`, `resolve_domain`, `domain_redirect` (a client domain's own URL redirects), `domain_site_files` (its robots.txt and the published pages for its sitemap), `domain_settings` (its 404 page and favicon), `resolve_app_domain` (the agency's own sign-in page), `get_public_form`,
  `submit_form` (also with the visitor's tracking, which goes through `apply_contact_tracking`), `get_public_calendar`, `calendar_busy`, `book_appointment`, `calendar_team_busy`,
  `book_team_appointment`, `book_collective_appointment` (collective calendars: everyone on the team attends), `published_page_values`, `published_page_tracking` (pixel id and head / body code of a published page, never the token), website (HTML) pages `published_page_kind` and `submit_site_form` (both versions), `save_form_lead` (two-step forms that turned it on), the website chat widget's look and first message `chat_widget`, `chat_start`, course certificates by code `get_certificate` (name, course, business and date only), review requests' private rating page `reputation_open`, `reputation_rate`, `reputation_review_link`, `reputation_testimonial` (by the link's token), the reviews widget `public_reviews` (reviews the customer allowed and the team chose to show), and the guest review links `review_guest_open`,
  `review_guest_comment`, `review_guest_decide`, which check the link token and password); never grant `anon` table rows.
- Trusted server steps (reading clients' encrypted payment keys, recording checkouts, applying
  payment/billing events after a verified webhook or provider check) use `withService` (role
  `app_service`, which only the app's own database login can assume): `get_checkout`,
  `create_order`, `get_checkout_extras`, `price_checkout`, `create_checkout_order` (order bumps and coupons), `product_stock` (limited stock: what's left), `complete_free_order` (a coupon that takes the whole order off), upsells and downsells after a paid order (`get_offer`, `create_offer_order`, `order_offer_state`, `product_has_offers`, after checking the signed offer link), the owner invitation for a client account sold on a subscription (`subscription_onboarding_invite`), `refund_claim`, `refund_finish`, `record_provider_refund` (refunds),
  GST invoices (`product_gst`, `get_invoice` after checking the signed invoice link, `order_invoice_id`, `subscription_invoice_id`, credit notes by their signed link `get_credit_note`, the tick's invoice and credit note emails to buyers `invoice_emails_due`, `invoice_mark_emailed`; invoices themselves are issued by the `issue_invoice` trigger; ASR's invoices to agencies by `issue_agency_invoice` after a verified billing webhook),
  subscriptions and instalments (`get_billing`, `save_razorpay_plan`, `create_subscription_checkout`, `get_subscription_checkout`, `subscription_charged`,
  `subscription_status`, `subscription_cancel_claim`, `subscription_cancel_result`, pausing (`subscription_pause_claim`, `subscription_pause_result`, `subscription_paused`), free trials `product_trial_days`, `set_subscription_trial`, `subscription_trial_info`, `subscription_trial_started`, plan changes `student_change_plan`, `plan_change_claim`, `plan_change_result`, `apply_due_plan_change`, `agency_plan_changed`, `apply_agency_pending_plan`), `get_order`, `get_webhook_secret`, `mark_order_paid`, `apply_billing_event`,
  Meta datasets (`get_meta_dataset`: the sealed Conversions API token for sending events and "Send test event"), the "Send Meta event" step and its delivery log (`workflow_meta_context`, `record_meta_event`, `meta_event_log_prune`) automatic Meta events and the browser-event relay (`meta_auto_claim`, `meta_auto_finish`, `meta_event_sent`, `meta_relay_target`, and `meta_thankyou_event` for the thank-you page's Purchase after checking the signed reference),
  `get_calendar_connection`, `save_calendar_tokens`, `get_appointment_for_sync`, `set_appointment_external_event`, `set_appointment_sync`, two-way moves (`appointments_external_due`, `apply_external_move`), paid bookings (`calendar_booking_price`, `link_booking_order`, `cancel_booking_hold`, `order_booking`, and the tick's `release_booking_holds`), form team notifications (`form_notifications_due`) and confirmation emails to the person (`form_confirmations_due`), the agency's paid mailbox checker for form submissions (`form_mailbox_checker`),
  client billing details after checking the signed form link (`billing_details_form`, `billing_details_submit`), proposals, estimates, contracts and invoices after checking the signed document link (`document_public`, `document_respond`, the client's answers to its fields `document_fill`, other signers on their own signed link (`document_signer_public`, `document_signer_respond`), reminders to sign (`document_sign_reminders_due`, `document_sign_reminder_claim`), and paying them online: `document_checkout`, `create_document_order`, and for recurring ones `create_document_subscription`), the tick's paid-invoice emails (`documents_email_due`, `document_mark_emailed`) and payment reminders for unpaid invoices (`document_reminders_due`, `document_reminder_claim`), recurring invoices (`recurring_invoices_due`, `recurring_invoice_issue`, `recurring_invoice_failed`),
  people's own calendars (`get_user_calendar_connection`, `save_user_calendar_tokens`, `calendar_host_connections`),
  Zoom via Composio (`get_user_meeting_connection`, `set_meeting_connection_error`, `calendar_zoom_hosts`, `set_appointment_meeting`),
  the visitor's tracking on webinar registrations, bookings, orders, subscriptions and trigger-link clicks (`save_conversion_tracking`),
  `get_messaging_channel`, `message_dnd` (Do not disturb, asked before every send), `messages_scheduled_due` ("Send later" messages that are due), `set_message_status`, `update_message_status`, `record_inbound_message`, `set_channel_error`, incoming WhatsApp files (`set_inbound_media`, `inbound_media_due`, `set_inbound_media_files`),
  built-in email via Amazon SES (`email_sender`, `email_count_sent`, `ses_event` after checking the SNS signature,
  `sending_domains_to_check`, `set_sending_domain_status`, and the same for agency domains `agency_sending_domains_to_check`, `set_agency_sending_domain_status`, SES tenants per account `email_tenant_state`, `email_tenant_record`),
  background checks of clients' custom domains with Vercel (`custom_domains_to_check`, `set_custom_domain_check`),
  replies received by Amazon SES after checking the SNS signature and the signed reply address (`record_ses_inbound`, `set_ses_inbound_files`, and `email_reply_target` for the Reply-To of built-in sends), incoming email from clients' mailboxes (`imap_channels_due`, `set_imap_state`, `record_inbound_email`, and the Sent folder: `record_mailbox_sent_email`, `set_mailbox_message_files`, `set_imap_sent_state`),
  WhatsApp Embedded Signup's app-level webhook and the setup guide's webhook check (`whatsapp_embedded_channels`, `whatsapp_webhook_seen`), and numbers registered later when Meta's /register failed at connect (`whatsapp_set_registration`, `whatsapp_registrations_due`),
  the WhatsApp (QR) worker (`wa_auth_read`, `wa_auth_write`, `wa_auth_clear`, `wa_qr_channels`, `wa_qr_set_state`),
  several WhatsApp (QR) numbers per account (`whatsapp_qr_route` picks the sending number, `whatsapp_qr_used`, `whatsapp_qr_down_alerts`, and the tick's alert emails `team_notifications_email_due`),
  WhatsApp templates (`wa_template_submitted`, `wa_template_status`, `wa_template_sync`),
  the OAuth server for the MCP connector (`oauth_register_client`, `oauth_client_secret`, `oauth_take_code`, `oauth_issue_tokens`,
  `oauth_refresh`, `oauth_resolve_token`, `oauth_revoke`),
  booking messages and the visitor's manage link (`appointment_due_reminders`, `appointment_mark_reminder`, `appointment_queue_message`,
  `appointment_set_origin`, `public_appointment`, `cancel_appointment_public`, `reschedule_appointment_public`, after checking the signed link),
  website chat replies and the visitor's next messages (`chat_visitor_messages`, `chat_visitor_send`, after checking the signed chat session),
  AI replies on website chat and WhatsApp with the account's own AI key (`conversation_ai_claim`, `conversation_ai_reply`),
  the social planner's publisher on the worker and "Post now" (`social_publish_claim`, which returns the sealed Page token, and `social_target_result`),
  the social planner's comments, DMs and insights (`social_route`, `social_identity_name`, `social_record_inbound` after checking the webhook signature, `social_send_context`, `social_send_result`, `social_outbox_due`, `workflow_social_queue`, `social_account_tokens`, `social_webhooks_result`, `social_insights_due`, `social_insights_save`, `social_followers_due`, `social_followers_save`), the social planner's RSS feeds (`social_feeds_due`, `social_feed_record`), Meta's data deletion and deauthorize callbacks after checking the signed_request (`social_meta_user_disconnect`, which also clears Meta Ads tokens from Facebook Login),
  the AI generator runner (`ai_jobs_claim`, `ai_job_*`, including `ai_job_wait`, `ai_job_save_asset` and `ai_job_funnel_assets` for images),
  support tickets' emails (the tick's `support_email_claim`, `support_email_sent`, `support_staff_email_claim`, and replies received by Resend after checking the webhook signature and the signed reply address, `support_record_email`; docs/SUPPORT.md),
  the help chat's assistant answers for the signed-in person (`support_chat_ai_left`, `support_chat_ai_reply`, after the person's own message went through RLS),
  the jobs tick's hard delete of agencies and client accounts archived 7 days ago (`purge_archived`) and of their Storage files (`orphan_storage_files`),
  funnel stats' page views from the published pages' tracker after checking the signed page token (`record_page_view`, now `page_visited`, which also starts the "Visited a page" automations) and the tick's `page_visits_prune`, form analytics from the public form's beacon (`record_form_event`) and the tick's `form_visits_prune`,
  the automations runner (`claim_due_enrollments`, test runs `claim_test_enrollments` and `test_enrollment_ids`, `advance_enrollment`, `workflow_*`, including the "Inbound webhook" trigger's `workflow_inbound` (the public route `/api/hooks/workflows/<key>`, found by the workflow's secret key, 64 KB and rate limited) and `workflow_webhook` for `{{webhook.*}}`, lead scoring `workflow_adjust_score`, `workflow_lead_score`, including the funnel helpers `workflow_funnel`, `workflow_webinar`, `workflow_register_webinar`, and `account_time_zones` for `{{right_now.*}}` in each client account's own time zone, also used by broadcasts and form confirmations) and broadcasts
  (`claim_broadcast_batch`, `broadcast_queue_message`, `finish_broadcast_recipient`, `broadcast_ab_decide` (A/B test winners), `unsubscribe_contact`), and the
  student portal (`student_*`, including `student_submit_quiz`, which grades lesson quizzes, `student_save_video_position` (where they are in a lesson video), `student_certificate`, `student_bundles` (a bundle's included courses), the documents sent to the student `student_documents`, and lesson comments `student_lesson_comments`, `student_add_lesson_comment`, `student_delete_lesson_comment`, `community_*`, community events `student_events` (and the tick's scheduled team posts `community_publish_due`), members' posts waiting for approval (`community_submit_post`, `student_pending_posts`, `community_delete_own_pending`), joining groups (`student_join_info`, `student_join_group`, `student_cancel_join`), member chat (`student_chats`, `student_chat`, `student_send_chat`, `student_block_member`, `student_chat_unread`, `member_chat_notice`), the bell `student_notifications` and `student_mark_notifications_read`, `ensure_general_community`, `queue_system_email`, `workflow_grant_*`), webinars (`get_public_webinar`, `register_webinar`,
  `webinar_room`, `webinar_track`, `webinar_vote`, `webinar_ask`, `webinar_my_questions`, `webinar_live_feed`, `webinar_live_post`, `webinar_due_reminders`, `webinar_mark_reminder`, the tracked join link `webinar_join`, `webinar_join_by_email`, watch-time beats `webinar_watch` after checking the signed room link, and the tick's `webinar_watch_finalize`), the Paid VSL watch page (`vsl_watch_open`, `vsl_watch`, after checking the signed thank-you reference or watch link, and `workflow_vsl_watch` for `{{funnel.watch_link}}`) after checking the signed student session.

## Conventions
- pnpm workspaces; internal packages ship TypeScript source (no build step).
- Business logic goes in `packages/core` (takes a `UserTx`), not in pages or actions.
- Server actions use `runAction` and the `ActionForm` component for inline errors.
- Schema changes: edit `packages/db/src/schema`, run `pnpm db:generate`; policies, functions
  and triggers go in custom SQL migrations.
- `pnpm-workspace.yaml` blocks package versions published in the last 7 days.
- Vercel builds `main` only (`git.deploymentEnabled` in `vercel.json`); PR branches get no preview deploys. Every push to
  `main` is a production deploy against the daily deploy limit, so batch merges and keep one push to `main` at a time.

## Checks before committing
```bash
bash scripts/test-db.sh start && export TEST_DATABASE_URL=postgres://postgres@localhost:54329/postgres
pnpm typecheck && pnpm test
```
