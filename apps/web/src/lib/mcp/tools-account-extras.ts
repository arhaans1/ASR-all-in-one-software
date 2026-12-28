import "server-only";
import {
  accountIntakeForm,
  AI_PROVIDER_KEYS,
  AI_PROVIDERS,
  applyIntakeTaxProfile,
  canManage,
  deleteAiCredential,
  disconnectMyCalendar,
  disconnectMyComposioGoogle,
  disconnectMyZoom,
  fieldShown,
  getAiConnection,
  getClientIntake,
  getMyCalendarConnections,
  getMyProfileDetails,
  getMyZoomConnection,
  getPreferences,
  getTaxProfile,
  getWorkspaces,
  matchAccounts,
  listAiCredentials,
  listApiTokens,
  listIntakeQuestionFiles,
  listIntakeUploads,
  listMyOAuthApps,
  listTeamNotifications,
  markTeamNotificationRead,
  removeIntakeUpload,
  revokeApiToken,
  revokeMyOAuthApp,
  saveIntakeSection,
  saveMyProfile,
  savePreferences,
  saveTaxProfile,
  sectionShown,
  setAiModel,
  setAccountPin,
  setClientTaskDone,
  completeOnboarding,
  assertEmailFree,
  cancelEmailChange,
  cleanNewEmail,
  emailChangeLinks,
  emailChangeWait,
  myPendingEmailChange,
  seesClientSide,
  submitOnboarding,
  switcherPrefs,
  syncIntakeSteps,
  UserFacingError,
  type IntakeField,
} from "@asr/core";
import { z } from "zod";
import { deliverAuthEmails } from "@/lib/auth-email-delivery";
import { sendCommWebhooksSoon } from "../comm-webhooks";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * The client account's own settings pages and the person's own My profile pages, as tools (docs/MCP-TOOLS.md
 * "Account settings, onboarding and My profile"): the GST / invoice profile, Settings → AI (models, removing keys and
 * connection links; keys are never taken or shown), the client's onboarding form and steps, and the person's own
 * profile, theme, alerts and connections (disconnecting only: connecting needs the browser). Everything runs as the
 * person (row-level security), with the same checks as the app's actions.
 */
export function accountExtraTools(tool: ToolFn, ctx: McpCtx) {
  // ── My profile (the signed-in person's own rows) ──
  tool(
    "get_my_profile",
    "Your own profile (My profile): name, sign-in email, a sign-in email change waiting for confirmation (pendingEmail), phone, time zone and light/dark theme.",
    {},
    async () => {
      const [p, prefs, pending] = await ctx.as((tx) => Promise.all([getMyProfileDetails(tx, ctx.userId), getPreferences(tx, ctx.userId), myPendingEmailChange(tx)]));
      return {
        fullName: p.fullName,
        email: p.email,
        pendingEmail: pending?.newEmail ?? null,
        pendingEmailSentAt: pending?.sentAt ?? null,
        phone: p.phone,
        timeZone: p.timeZone,
        theme: typeof prefs.theme === "string" ? prefs.theme : "system",
        url: `${ctx.origin}/account`,
      };
    },
    { readOnly: true },
  );

  // Your own sign-in email (docs/ARCHITECTURE.md "Changing your sign-in email"): only ever your own; nothing changes
  // until both the new and the current address confirm the link we email them.
  tool(
    "request_email_change",
    "Start changing your own sign-in email. We email a confirmation link to the new address and to your current one; nothing changes until both are confirmed, and you keep the same account, so every client account, role and record stays yours. Call it again with the same address to resend (at most once a minute). Refused when someone else already uses the address. It can't change anyone else's email.",
    { new_email: z.string().max(320).describe("The new sign-in email") },
    async ({ new_email }) => {
      const { current, email, pending } = await ctx.as(async (tx) => {
        const me = await getMyProfileDetails(tx, ctx.userId);
        const email = cleanNewEmail(new_email, me.email);
        await assertEmailFree(tx, email);
        return { current: me.email, email, pending: await myPendingEmailChange(tx) };
      });
      if (!current) throw new UserFacingError("Your account has no sign-in email yet. Set one in the app.");
      const wait = emailChangeWait(pending?.sentAt ?? null);
      if (wait > 0) throw new UserFacingError(`A confirmation email just went out. Try again in ${wait} seconds.`);
      const { currentTokenHash, newTokenHash } = await emailChangeLinks({ currentEmail: current, newEmail: email });
      // Supabase's field names, as its Send Email Hook gives them: token_hash goes to the new address, token_hash_new to the current one.
      const sent = await deliverAuthEmails(
        {
          user: { id: ctx.userId, email: current, new_email: email },
          email_data: { email_action_type: "email_change", token_hash: newTokenHash, token_hash_new: currentTokenHash, redirect_to: `${ctx.origin}/auth/confirm?next=${encodeURIComponent("/account")}` },
        },
        ctx.origin,
      );
      if (!sent.ok) throw new UserFacingError("Couldn't send the confirmation emails. Try again in a minute.");
      return { pendingEmail: email, currentEmail: current, message: `Confirmation links sent to ${email} and ${current}. Your sign-in email changes once both are opened.`, url: `${ctx.origin}/account` };
    },
  );

  tool(
    "cancel_email_change",
    "Cancel your own sign-in email change that's waiting for confirmation: the links already sent stop working and you keep your current email.",
    {},
    async () => {
      const cancelled = await ctx.as((tx) => cancelEmailChange(tx));
      return { cancelled, message: cancelled ? "Email change cancelled." : "There was no email change waiting." };
    },
  );

  tool(
    "update_my_profile",
    "Change your own name, phone or time zone (an IANA zone such as Asia/Kolkata; \"\" uses the account's). Only what you pass changes. A phone number that signs you in with WhatsApp codes changes only in the app (My profile). Your sign-in email changes with request_email_change; your password in the app.",
    { full_name: z.string().max(100).optional(), phone: z.string().max(24).optional().describe('"" removes it'), time_zone: z.string().max(64).optional().describe('e.g. Asia/Kolkata; "" removes it') },
    async ({ full_name, phone, time_zone }) => {
      if ([full_name, phone, time_zone].every((v) => v === undefined)) throw new UserFacingError("Pass at least one of full_name, phone or time_zone.");
      return ctx.as(async (tx) => {
        const cur = await getMyProfileDetails(tx, ctx.userId);
        await saveMyProfile(tx, ctx.userId, { fullName: full_name ?? cur.fullName, phone, timeZone: time_zone ?? cur.timeZone }, { signIn: false });
        const p = await getMyProfileDetails(tx, ctx.userId);
        return { fullName: p.fullName, phone: p.phone, timeZone: p.timeZone };
      });
    },
  );

  tool(
    "set_my_theme",
    "Your light or dark theme in the app (system follows the device). It follows you to every device.",
    { theme: z.enum(["light", "dark", "system"]) },
    async ({ theme }) => {
      await ctx.as((tx) => savePreferences(tx, ctx.userId, { theme }));
      return { theme };
    },
  );

  // ── The account switcher's pins and recents (docs/HIERARCHY.md "Account switcher") ──
  tool(
    "list_account_switcher",
    "Your account switcher (top of the sidebar): the client accounts you pinned (shown first), the ones you opened last (newest first), and, with search, the accounts whose name, address or agency contains it (any case), pinned first. Pins and recents follow you to every device.",
    { search: z.string().max(100).optional().describe("Part of a name, address or agency name; leave out to list pins and recents only"), limit: z.number().int().min(1).max(200).default(50) },
    async ({ search, limit }) => {
      const [ws, prefs] = await ctx.as((tx) => Promise.all([getWorkspaces(tx, ctx.userId), getPreferences(tx, ctx.userId)]));
      const { pins, recent } = switcherPrefs(prefs);
      const byId = new Map(ws.subAccounts.map((s) => [s.id, s]));
      const row = (s: (typeof ws.subAccounts)[number]) => ({ id: s.id, name: s.name, address: s.line ?? null, agency: s.agencyName, agencyId: s.agencyId, pinned: pins.includes(s.id), url: `${ctx.origin}/s/${s.id}/dashboard` });
      const hits = search !== undefined ? matchAccounts(ws.subAccounts, search, pins) : null;
      return {
        pinned: pins.flatMap((id) => byId.get(id) ?? []).map(row),
        recent: recent.flatMap((id) => byId.get(id) ?? []).map(row),
        ...(hits ? { matches: hits.slice(0, limit).map(row), totalMatches: hits.length } : {}),
        totalAccounts: ws.subAccounts.length,
      };
    },
    { readOnly: true },
  );

  tool(
    "pin_account",
    "Pin a client account to the top of your account switcher, or unpin it (pinned: false). Up to 100 pins; only accounts you can open.",
    { sub_account_id: z.uuid().describe("Client account id from list_workspaces"), pinned: z.boolean().default(true) },
    async ({ sub_account_id, pinned }) => {
      const pins = await ctx.as((tx) => setAccountPin(tx, ctx.userId, sub_account_id, pinned));
      return { pinned: pins.includes(sub_account_id), pins };
    },
  );

  tool(
    "list_my_connections",
    "Your own connections on My profile: your calendar (Google or Outlook through ASR's own apps, or a Google Calendar connected earlier through Composio, which keeps working until you reconnect or disconnect it) with its account and any error, Zoom, and the AI apps connected to your sign-in. Connecting happens in the app (it needs the browser): Connect Google Calendar uses ASR's own Google app.",
    {},
    async () => {
      const [cal, zoom, apps] = await ctx.as((tx) => Promise.all([getMyCalendarConnections(tx, ctx.userId), getMyZoomConnection(tx, ctx.userId), listMyOAuthApps(tx)]));
      return {
        calendar: {
          inUse: cal.active,
          accountEmail: cal.accountEmail,
          lastError: cal.lastError,
          googleOrOutlook: cal.direct ? { provider: cal.direct.provider, accountEmail: cal.direct.accountEmail, lastError: cal.direct.lastError, lastSyncedAt: iso(cal.direct.lastSyncedAt) } : null,
          googleViaComposio: cal.composioGoogle ? { status: cal.composioGoogle.status, accountEmail: cal.composioGoogle.accountEmail, lastError: cal.composioGoogle.lastError } : null,
        },
        zoom: zoom ? { status: zoom.status, lastError: zoom.lastError } : null,
        aiApps: apps.map((a) => ({ id: a.id, name: a.client_name, connectedAt: iso(a.created_at), lastUsedAt: iso(a.last_used_at) })),
        url: `${ctx.origin}/account/calendar`,
      };
    },
    { readOnly: true },
  );

  tool(
    "disconnect_my_calendar",
    "Disconnect your own calendar: which google_or_outlook (the direct connection) or google_via_composio. New bookings stop going to it and stop blocking your busy times; events already made stay in your calendar. Ask the user first.",
    { which: z.enum(["google_or_outlook", "google_via_composio"]).default("google_or_outlook") },
    async ({ which }) => {
      await ctx.as(async (tx) => {
        const cal = await getMyCalendarConnections(tx, ctx.userId);
        if (which === "google_via_composio") {
          if (!cal.composioGoogle) throw new UserFacingError("Google Calendar isn't connected through Composio.");
          await disconnectMyComposioGoogle(tx, ctx.userId);
        } else {
          if (!cal.direct) throw new UserFacingError("No Google or Outlook calendar is connected directly.");
          await disconnectMyCalendar(tx, ctx.userId);
        }
      });
      return { disconnected: which };
    },
    { destructive: true },
  );

  tool(
    "disconnect_my_zoom",
    "Disconnect your own Zoom. Bookings on calendars that add Zoom meetings for you stop getting a Zoom link. Ask the user first.",
    {},
    async () => {
      await ctx.as(async (tx) => {
        if (!(await getMyZoomConnection(tx, ctx.userId))) throw new UserFacingError("Zoom isn't connected.");
        await disconnectMyZoom(tx, ctx.userId);
      });
      return { disconnected: "zoom" };
    },
    { destructive: true },
  );

  tool(
    "disconnect_my_ai_app",
    "Disconnect an AI app from your sign-in (app_id from list_my_connections). It loses access at once, including this connection if you pick it. Ask the user first.",
    { app_id: z.uuid() },
    async ({ app_id }) => {
      await ctx.as((tx) => revokeMyOAuthApp(tx, ctx.userId, app_id));
      return { disconnected: true };
    },
    { destructive: true },
  );

  tool(
    "list_my_alerts",
    "Your unread alerts in a client account (the ones shown at the top of every page, e.g. a WhatsApp number was unlinked or someone mentioned you), newest first.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const list = await ctx.as((tx) => listTeamNotifications(tx, a.scope.subAccountId, ctx.userId));
      return list.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link ? `${ctx.origin}${n.link}` : null, createdAt: iso(n.createdAt) }));
    },
    { readOnly: true },
  );

  tool(
    "dismiss_my_alert",
    "Dismiss one of your alerts (alert_id from list_my_alerts): it's marked read and no longer shown.",
    { ...subArg, alert_id: z.uuid() },
    async ({ sub_account_id, alert_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => markTeamNotificationRead(tx, a.scope.subAccountId, alert_id));
      return { dismissed: true };
    },
  );

  // ── Settings → GST (the business profile on GST invoices) ──
  const taxOut = (p: Awaited<ReturnType<typeof getTaxProfile>>, sub: string) => ({
    gstin: p.gstin,
    legalName: p.legalName,
    address: p.address,
    hsnSac: p.hsnSac,
    gstRate: p.gstRate,
    invoicePrefix: p.invoicePrefix,
    emailBuyers: p.emailBuyers,
    complete: p.complete,
    nextInvoiceNumber: p.nextNumber,
    url: `${ctx.origin}/s/${sub}/profile?tab=gst`,
  });

  tool(
    "get_tax_profile",
    "A client account's GST and invoice settings (Settings → GST): GSTIN, legal name, registered address, default HSN/SAC, GST rate, invoice number prefix, whether buyers are emailed their invoices, and the next invoice number. Invoices are issued only once GSTIN, legal name and address are set (complete).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      return taxOut(await ctx.as((tx) => getTaxProfile(tx, a.scope.subAccountId)), a.scope.subAccountId);
    },
    { readOnly: true },
  );

  tool(
    "update_tax_profile",
    "Change a client account's GST and invoice settings. Only what you pass changes; null clears gstin, legal_name, address or hsn_sac. A GSTIN needs the legal name and registered address. invoice_prefix is 1 to 3 letters or numbers. New invoices use the new details; issued ones don't change.",
    {
      ...subArg,
      gstin: z.string().max(20).nullable().optional(),
      legal_name: z.string().max(200).nullable().optional(),
      address: z.string().max(500).nullable().optional().describe("Registered address, including the state"),
      hsn_sac: z.string().max(8).nullable().optional().describe("Default HSN/SAC code, 4 to 8 digits"),
      gst_rate: z.number().int().min(1).max(40).optional().describe("Percent, default 18"),
      invoice_prefix: z.string().max(3).optional(),
      email_buyers: z.boolean().optional().describe("Email buyers their invoices and credit notes"),
    },
    async ({ sub_account_id, gstin, legal_name, address, hsn_sac, gst_rate, invoice_prefix, email_buyers }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if ([gstin, legal_name, address, hsn_sac, gst_rate, invoice_prefix, email_buyers].every((v) => v === undefined)) throw new UserFacingError("Pass at least one setting to change.");
      return ctx.as(async (tx) => {
        const cur = await getTaxProfile(tx, sub);
        await saveTaxProfile(tx, a.scope, {
          gstin: gstin === undefined ? cur.gstin : gstin,
          legalName: legal_name === undefined ? cur.legalName : legal_name,
          address: address === undefined ? cur.address : address,
          hsnSac: hsn_sac === undefined ? cur.hsnSac : hsn_sac,
          gstRate: gst_rate ?? cur.gstRate,
          invoicePrefix: invoice_prefix ?? cur.invoicePrefix,
          emailBuyers: email_buyers ?? cur.emailBuyers,
        });
        return taxOut(await getTaxProfile(tx, sub), sub);
      });
    },
  );

  // ── Settings → AI (admins; keys are pasted in the app and never shown) ──
  const aiAdmin = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!canManage(a.level)) throw new UserFacingError("Only admins can manage AI settings.");
    return a;
  };

  tool(
    "get_ai_settings",
    "A client account's Settings → AI (admins): which AI providers have the account's own key (provider, model, when saved; never the key), whether the agency's AI is included, which one is used now, the models each provider offers, and the AI app connection links made for this account (name, owner, last used; never the link).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await aiAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      const [conn, links] = await ctx.as((tx) => Promise.all([getAiConnection(tx, sub), listApiTokens(tx, sub)]));
      return {
        keys: conn.own.map((k) => ({ provider: k.provider, label: AI_PROVIDERS[k.provider]?.label ?? k.provider, model: k.model, savedAt: iso(k.updatedAt) })),
        agencyAi: conn.agency,
        inUse: conn.inUse ? { source: conn.inUse.source, label: conn.inUse.label } : null,
        providers: AI_PROVIDER_KEYS.map((p) => ({ provider: p, label: AI_PROVIDERS[p].label, models: AI_PROVIDERS[p].models.map((m) => m.id) })),
        connectionLinks: links.map((l) => ({ id: l.id, name: l.name, owner: l.ownerName, createdAt: iso(l.createdAt), lastUsedAt: iso(l.lastUsedAt) })),
        url: `${ctx.origin}/s/${sub}/settings/ai`,
      };
    },
    { readOnly: true },
  );

  tool(
    "set_ai_model",
    "Change the model used with one of the account's saved AI keys (provider and model from get_ai_settings). The key itself is pasted in the app.",
    { ...subArg, provider: z.enum(AI_PROVIDER_KEYS as [string, ...string[]]), model: z.string().min(1).max(100) },
    async ({ sub_account_id, provider, model }) => {
      const a = await aiAdmin(sub_account_id);
      await ctx.as((tx) => setAiModel(tx, a.scope.subAccountId, provider, model));
      return { provider, model };
    },
  );

  tool(
    "delete_ai_key",
    "Remove the account's own key for an AI provider. AI features then use another saved key, or the agency's AI when it's included, or stop. Ask the user first.",
    { ...subArg, provider: z.enum(AI_PROVIDER_KEYS as [string, ...string[]]) },
    async ({ sub_account_id, provider }) => {
      const a = await aiAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        if (!(await listAiCredentials(tx, sub)).some((k) => k.provider === provider)) throw new UserFacingError("This account has no key saved for that provider.");
        await deleteAiCredential(tx, sub, provider);
      });
      return { deleted: provider };
    },
    { destructive: true },
  );

  tool(
    "revoke_ai_connection_link",
    "Turn off one of the account's AI app connection links (link_id from get_ai_settings connectionLinks). Apps using it lose access at once. New links are made in the app. Ask the user first.",
    { ...subArg, link_id: z.uuid() },
    async ({ sub_account_id, link_id }) => {
      const a = await aiAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        if (!(await listApiTokens(tx, sub)).some((l) => l.id === link_id)) throw new UserFacingError("No active connection link with that id in this client account.");
        await revokeApiToken(tx, sub, link_id);
      });
      return { revoked: true };
    },
    { destructive: true },
  );

  // ── Client onboarding (the client's own form and steps; the team reads it with get_client_intake) ──
  const onboarding = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "onboarding");
    return a;
  };
  const question = (f: IntakeField, value: unknown) => {
    const base = { key: f.key, label: f.label, kind: f.kind, required: !!f.counted, ...(f.help ? { help: f.help } : {}) };
    if (f.kind === "secret" || f.kind === "gateway_secret") return { ...base, note: "A login or secret key: the client enters it in the app; it's never sent or shown here." };
    return {
      ...base,
      ...(f.kind === "select" || f.kind === "multiselect" ? { options: f.options } : {}),
      ...(f.kind === "table" ? { columns: f.columns.map((c) => ({ key: c.key, label: c.label })), maxRows: f.maxRows } : {}),
      // File questions: the files are listed in questionFiles; add one with attach_onboarding_file.
      ...(f.kind === "file" ? { accept: f.accept, maxFiles: f.maxFiles } : {}),
      value: value ?? null,
    };
  };
  const intakeResult = (sub: string, r: { status: string; completion: number }, ticked: string[], note?: string) => ({
    status: r.status,
    completion: r.completion,
    stepsTicked: ticked,
    ...(note ? { note } : {}),
    url: `${ctx.origin}/s/${sub}/dashboard/onboarding`,
  });

  tool(
    "get_onboarding_form",
    "The client's onboarding form (Onboarding): every section that applies with its questions (key, label, kind, options or table columns, required) and the current answers, its status and completion, and the uploaded files (with ids). Fill it with save_onboarding_answers. The onboarding steps are on get_project.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await onboarding(sub_account_id);
      const sub = a.scope.subAccountId;
      const [form, intake, uploads, questionFiles] = await ctx.as((tx) => Promise.all([accountIntakeForm(tx, sub), getClientIntake(tx, sub), listIntakeUploads(tx, sub), listIntakeQuestionFiles(tx, sub)]));
      return {
        status: intake.status,
        completion: intake.completion,
        submittedAt: intake.submittedAt,
        sections: form.sections
          .filter((s) => sectionShown(s, intake.answers, form.sections))
          .map((s) => ({ key: s.key, title: s.title, ...(s.description ? { description: s.description } : {}), questions: s.fields.filter((f) => fieldShown(s, f, intake.answers)).map((f) => question(f, intake.answers[s.key]?.[f.key])) })),
        loginsSaved: intake.secretsSaved.map((x) => x.kind),
        files: uploads.map((u) => ({ id: u.id, kind: u.kind, name: u.name, url: u.url })),
        questionFiles: questionFiles.map((f) => ({ id: f.id, section_key: f.section, question_key: f.field, name: f.name, mime: f.mime })),
        url: `${ctx.origin}/s/${sub}/dashboard/onboarding`,
      };
    },
    { readOnly: true },
  );

  tool(
    "save_onboarding_answers",
    "Save answers in one section of the client's onboarding form (section_key and question keys from get_onboarding_form): text as strings, select as an option value, multiselect as a list of values, checkbox as true/false, tables as a list of rows ({column key: text}). Only the questions passed change. GST details in the business section also go to the GST invoice profile when they can. Logins and secret keys are entered in the app. Onboarding steps the answers complete are ticked.",
    { ...subArg, section_key: z.string().min(1).max(64), answers: z.record(z.string(), z.unknown()) },
    async ({ sub_account_id, section_key, answers }) => {
      const a = await onboarding(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const saved = await saveIntakeSection(tx, a.scope, section_key, answers);
        const tax = section_key === "business" || section_key === "contact" ? await applyIntakeTaxProfile(tx, a.scope, saved.answers) : null;
        const ticked = await syncIntakeSteps(tx, sub);
        return intakeResult(sub, saved, ticked, section_key === "business" && tax === "pending" ? "The GST details are saved. The agency team adds them to the invoices." : undefined);
      });
    },
  );

  tool(
    "submit_onboarding_form",
    "Mark the client's onboarding form as done (the client can still change answers afterwards). Ask the user first.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await onboarding(sub_account_id);
      const sub = a.scope.subAccountId;
      const out = await ctx.as(async (tx) => {
        // Every required step done too: onboarding is complete (a locked account opens; docs/ONBOARDING-REVAMP.md
        // "Onboarding lock"). The client's own first submit also posts their line in Team Chat.
        const r = await submitOnboarding(tx, a.scope, { clientSide: seesClientSide(a) });
        return { ...intakeResult(sub, r, r.ticked), onboardingComplete: r.complete, appUnlocked: r.unlocked, ...(r.chatMessageId ? { teamChatPosted: true } : {}) };
      });
      if ("teamChatPosted" in out) sendCommWebhooksSoon();
      return out;
    },
  );

  tool(
    "remove_onboarding_file",
    "Take a file back out of the onboarding form (file_id from get_onboarding_form files; only files you added). It's archived in the Library. Steps already ticked stay ticked.",
    { ...subArg, file_id: z.uuid() },
    async ({ sub_account_id, file_id }) => {
      const a = await onboarding(sub_account_id);
      await ctx.as((tx) => removeIntakeUpload(tx, a.scope.subAccountId, file_id));
      return { removed: true };
    },
    { destructive: true },
  );

  tool(
    "set_onboarding_step",
    "Tick (done true) or untick one of the client's own onboarding steps (task_id from get_project's onboarding steps). Steps the agency team ticks are refused.",
    { ...subArg, task_id: z.uuid(), done: z.boolean() },
    async ({ sub_account_id, task_id, done }) => {
      const a = await onboarding(sub_account_id);
      const finished = await ctx.as(async (tx) => {
        await setClientTaskDone(tx, task_id, done);
        return done ? completeOnboarding(tx, a.scope.subAccountId) : { complete: false, unlocked: false };
      });
      return { task_id, done, onboardingComplete: finished.complete, appUnlocked: finished.unlocked, url: `${ctx.origin}/s/${a.scope.subAccountId}/dashboard/onboarding` };
    },
  );
}
