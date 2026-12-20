import { AI_REPLY_CHANNELS, canManage, chatEmbedCode, chatWidgetSettings, DEFAULT_HANDOFF, embeddedSignupConfig, getAiConnection, getConversationAi, listChannels, listHostCandidates, listKnowledgePages, listWhatsAppQrNumbers, countryFromTimeZone, DEFAULT_COUNTRY, WEEKDAYS } from "@asr/core";
import { ArrowLeft, Bot, Mail, MessageCircle, type LucideIcon } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Suspense, type ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Card, CardBody, CardHeader, Field, Label, PageHeader, Textarea } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { KnowledgeField } from "./knowledge-field";
import { connectEmailAction, connectImapAction, connectWhatsAppAction, disconnectChannelAction, saveChatWidgetAction, saveConversationAiAction } from "../actions";
import { QrNumbersCard } from "./qr-numbers";
import { RetryWhatsAppRegistration, WhatsAppEmbeddedSignup } from "./whatsapp-embedded";
import { WhatsAppGuideBody, WhatsAppGuideLive } from "./whatsapp-guide";
import { SetupDialog } from "./setup-dialog";
import { ChannelTabs, type ChannelNotice, type TabStatus } from "./channel-tabs";
import { isChannelTab, type ChannelTabId } from "./channel-tab-ids";
import { setWabaAction } from "../templates/actions";

export const metadata = { title: "Channels" };

export default async function ChannelsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ tab?: string | string[] }> }) {
  const { subAccountId } = await params;
  const { tab } = await searchParams;
  const ctx = await requireModule(subAccountId, "conversations");
  const admin = canManage(ctx.level);
  const [channels, qrNumbers, people] = await asUser((tx) =>
    Promise.all([listChannels(tx, subAccountId), listWhatsAppQrNumbers(tx, subAccountId), listHostCandidates(tx, subAccountId).catch(() => [])]),
  );
  const qrCard = (
    <QrNumbersCard
      subAccountId={subAccountId}
      numbers={qrNumbers}
      me={{ userId: ctx.userId, admin }}
      people={people.map((p) => ({ userId: p.userId, name: p.name }))}
      timeZone={ctx.subAccount.timezone}
      defaultCountry={countryFromTimeZone(ctx.subAccount.timezone) ?? DEFAULT_COUNTRY}
    />
  );
  // Team members (not admins) manage only their own WhatsApp (QR) number here.
  if (!admin) {
    return (
      <>
        <Link href={`/s/${subAccountId}/conversations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <ArrowLeft className="size-4" /> Conversations
        </Link>
        <PageHeader title="Your WhatsApp" description="Link your own WhatsApp number to message your contacts from it. Admins manage the other channels." />
        <div className="grid gap-6 lg:grid-cols-2">{qrCard}</div>
      </>
    );
  }
  const [ai, aiConnection, knowledgePages] = await asUser((tx) => Promise.all([getConversationAi(tx, subAccountId), getAiConnection(tx, subAccountId).catch(() => null), listKnowledgePages(tx, subAccountId).catch(() => [])]));
  // The AI uses the account's AI connection (Settings → AI): its own key, else its agency's.
  const aiKey = aiConnection?.inUse ?? null;
  const email = channels.find((c) => c.kind === "email");
  const wa = channels.find((c) => c.kind === "whatsapp");
  const imap = channels.find((c) => c.kind === "imap");
  const chat = channels.find((c) => c.kind === "chat");
  const chatSettings = chatWidgetSettings(chat?.settings as Record<string, unknown> | undefined);
  const imapSync = (imap?.settings as { lastSyncAt?: string; createContacts?: boolean; sentPath?: string | null } | undefined) ?? {};
  const origin = await requestOrigin();
  const es = embeddedSignupConfig();
  const waSettings = (wa?.settings as { wabaId?: string; mode?: string; coexistence?: boolean; registration?: string; registrationError?: string; registrationNextAt?: string; nameStatus?: string } | undefined) ?? {};
  const waEmbedded = waSettings.mode === "embedded";
  const waPending = waEmbedded && waSettings.registration === "pending";
  const waWebhook = wa && !waEmbedded ? { url: `${origin}/api/channels/whatsapp/${wa.id}`, token: wa.verifyToken ?? "" } : null;

  // Each tab shows how many of its channels are connected (or on), and whether one needs attention; what needs
  // attention is also listed above the tabs, so it isn't missed on a tab that isn't open.
  const qrUp = qrNumbers.filter((n) => n.status === "connected").length;
  const qrDown = qrNumbers.filter((n) => n.status === "disconnected").length;
  const notices: ChannelNotice[] = [];
  if (wa?.lastError) notices.push({ tab: "whatsapp", text: `WhatsApp Business API needs attention: ${wa.lastError}` });
  else if (waPending) notices.push({ tab: "whatsapp", text: "WhatsApp Business API is saved but not registered with WhatsApp yet." });
  if (qrDown) notices.push({ tab: "whatsapp", text: `${qrDown === 1 ? "A WhatsApp (QR) number is" : `${qrDown} WhatsApp (QR) numbers are`} disconnected. Scan its QR code again to reconnect.` });
  if (email?.lastError) notices.push({ tab: "email", text: `Your own email (SMTP) needs attention: ${email.lastError}` });
  if (imap?.lastError) notices.push({ tab: "email", text: `Two-way email (IMAP) needs attention: ${imap.lastError}` });
  const tabStatus = (count: number, attention: boolean, word: string): TabStatus => ({
    count,
    attention,
    summary: attention ? `${count ? `${count} ${word}, ` : ""}needs attention` : count ? `${count} ${word}` : word === "on" ? "off" : "not connected",
  });
  const status: Record<ChannelTabId, TabStatus> = {
    whatsapp: tabStatus(qrUp + (wa ? 1 : 0), notices.some((n) => n.tab === "whatsapp"), "connected"),
    email: tabStatus((email ? 1 : 0) + (imap ? 1 : 0), notices.some((n) => n.tab === "email"), "connected"),
    chat: tabStatus((chat && chatSettings.enabled ? 1 : 0) + (ai.enabled ? 1 : 0), false, "on"),
  };

  return (
    <>
      <Link href={`/s/${subAccountId}/conversations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Conversations
      </Link>
      <PageHeader
        title="Channels"
        description="Where your messages come in and go out. Connect each channel once; everything lands in one inbox."
      />
      <ChannelTabs
        initial={isChannelTab(tab) ? tab : "whatsapp"}
        status={status}
        notices={notices}
        panels={{
          whatsapp: (
        <ChannelSection id="whatsapp" icon={MessageCircle} title="WhatsApp" description="Scan a QR code to link your WhatsApp numbers in a minute, or connect the official WhatsApp Business API for templates and broadcasts.">
          {qrCard}
        <Card className="lg:col-span-2">
          <CardHeader
            title="WhatsApp Business API"
            description={wa ? `Number ${wa.address}${waEmbedded ? " · connected with Facebook" : ""}` : "The official WhatsApp Business (Cloud) API on your own Meta account. Meta bills conversations to you."}
            actions={wa ? <Badge tone={waPending || wa.lastError ? "warning" : "success"}>{waPending ? "Pending registration" : wa.lastError ? "Needs attention" : "Connected"}</Badge> : null}
          />
          <CardBody className="space-y-3 text-sm">
            {wa?.lastError ? <p className="text-danger">Last problem: {wa.lastError}</p> : null}
            {wa ? (
              <>
              {waPending ? (
                <div className="space-y-2 rounded-lg border border-warning/40 bg-surface-muted p-3">
                  <p className="font-medium text-ink">Saved, but not registered with WhatsApp yet</p>
                  <p className="text-muted">{waSettings.registrationError || "Registration isn't finished yet."}</p>
                  <p className="text-xs text-muted">
                    Your Facebook connection is kept. We try again automatically when Meta approves the display name
                    {waSettings.registrationNextAt ? ` and on a schedule (next try ${new Date(waSettings.registrationNextAt).toISOString().slice(0, 16).replace("T", " ")} UTC)` : ""}. Messages can&apos;t be sent from this number until then.
                  </p>
                  <RetryWhatsAppRegistration subAccountId={subAccountId} />
                </div>
              ) : null}
              {waEmbedded ? (
                <p className="text-muted">Messages, delivery receipts and template reviews come in through ASR&apos;s Meta app: nothing more to set up.{waSettings.coexistence ? " The number keeps working in the WhatsApp Business app too." : ""}</p>
              ) : (
              <div className="space-y-2 rounded-lg bg-surface-muted p-3">
                <p className="font-medium text-ink">Finish in Meta → WhatsApp → Configuration → Webhook:</p>
                <p className="text-xs text-muted">Callback URL</p>
                <CopyLink url={`${origin}/api/channels/whatsapp/${wa.id}`} />
                <p className="text-xs text-muted">Verify token</p>
                <CopyLink url={wa.verifyToken ?? ""} />
                <p className="text-xs text-muted">Then subscribe to the “messages” and “message_template_status_update” fields.</p>
              </div>
              )}
              <div className="space-y-2 rounded-lg border border-line p-3">
                <p className="font-medium text-ink">Message templates</p>
                {(wa.settings as { wabaId?: string }).wabaId ? (
                  <p className="text-muted">WhatsApp Business Account {(wa.settings as { wabaId?: string }).wabaId}</p>
                ) : (
                  <p className="text-muted">Add your WhatsApp Business Account ID (WhatsApp Manager → Account tools → or API setup) to create and submit templates.</p>
                )}
                {!waEmbedded ? (
                  <ActionForm action={setWabaAction.bind(null, subAccountId)} className="flex flex-wrap items-end gap-2">
                    <Field label="WhatsApp Business Account ID" name="wabaId" required inputMode="numeric" defaultValue={(wa.settings as { wabaId?: string }).wabaId ?? ""} className="min-w-56 flex-1" autoComplete="off" />
                    <SubmitButton variant="secondary" size="sm">Check and save</SubmitButton>
                  </ActionForm>
                ) : null}
                <ButtonLink href={`/s/${subAccountId}/conversations/templates`} variant="secondary" size="sm">Manage templates</ButtonLink>
              </div>
              </>
            ) : es ? null : (
              <p className="text-muted">You need a Meta app with WhatsApp added, a phone number, a permanent (system user) access token and the app secret. “How to set up” walks you through it.</p>
            )}
            {es && !wa ? <WhatsAppEmbeddedSignup subAccountId={subAccountId} appId={es.appId} configId={es.configId} graphVersion={es.graphVersion} replace={false} /> : null}
            {es && waPending ? (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted">Connect with Facebook again</summary>
                <div className="mt-2">
                  <WhatsAppEmbeddedSignup subAccountId={subAccountId} appId={es.appId} configId={es.configId} graphVersion={es.graphVersion} replace existingWaba={waSettings.wabaId ?? null} />
                </div>
              </details>
            ) : null}
            {es && !wa ? <p className="text-xs text-muted">Or use your own Meta app: follow “How to set up”, then “Set up manually”.</p> : null}
            <div className="flex flex-wrap gap-2">
              <SetupDialog
                label={waEmbedded ? "Setup checks" : "How to set up"}
                title={waEmbedded ? "WhatsApp checks" : "WhatsApp (Cloud API) setup guide"}
                description={waEmbedded ? "Connected with Facebook: ASR's Meta app handles the app, secret, webhook and Live mode. These are checked live with Meta." : "Setting up WhatsApp on your own Meta app, step by step. Once connected, each step is checked live with Meta."}
              >
          {wa ? (
                  <Suspense fallback={<WhatsAppGuideBody checks={null} webhook={waWebhook} />}>
                    <WhatsAppGuideLive subAccountId={subAccountId} webhook={waWebhook} />
                  </Suspense>
                ) : (
                  <WhatsAppGuideBody checks={null} webhook={null} />
                )}
              </SetupDialog>
              <FormDialog trigger={wa ? "Replace" : es ? "Set up manually" : "Connect WhatsApp"} triggerVariant={wa || es ? "secondary" : "primary"} title="Connect WhatsApp" description="We check the number with Meta before saving. Secrets are stored encrypted." action={connectWhatsAppAction.bind(null, subAccountId)} submitLabel="Check and save">
                <Field label="Phone number ID" name="phoneNumberId" required inputMode="numeric" placeholder="From WhatsApp → API setup" autoComplete="off" />
                <Field label="Permanent access token" name="accessToken" type="password" required autoComplete="off" />
                <Field label="App secret" name="appSecret" type="password" required autoComplete="off" hint="App settings → Basic" />
                <Field label="WhatsApp Business Account ID" name="wabaId" inputMode="numeric" autoComplete="off" hint="optional; needed for templates" />
              </FormDialog>
              {wa ? (
                <ActionForm action={disconnectChannelAction.bind(null, subAccountId, "whatsapp")}>
                  <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </CardBody>
        </Card>

        </ChannelSection>
          ),
          email: (
        <ChannelSection
          id="email"
          icon={Mail}
          title="Email"
          description="Email goes out through the built-in email service from the start. Connect your own mailbox to send from it, or to see replies in Conversations."
          actions={<ButtonLink href={`/s/${subAccountId}/settings/email`} variant="secondary" size="sm">Email sending settings</ButtonLink>}
        >
        <Card>
          <CardHeader
            title="Your own email (SMTP)"
            description={email ? `Sending as ${email.displayName ? `${email.displayName} <${email.address}>` : email.address}` : "Optional: send from your own mailbox or sending service over SMTP (Gmail, Zoho, Outlook, Brevo…) instead of the built-in email service."}
            actions={email ? <Badge tone={email.lastError ? "warning" : "success"}>{email.lastError ? "Needs attention" : "Connected"}</Badge> : null}
          />
          <CardBody className="space-y-3 text-sm">
            {email?.lastError ? <p className="text-danger">Last problem: {email.lastError}</p> : null}
            <p className="text-muted">Replies go to your mailbox. Gmail and Zoho need an “app password”, not your normal password.</p>
            <div className="flex flex-wrap gap-2">
              <FormDialog trigger={email ? "Replace" : "Connect email"} triggerVariant={email ? "secondary" : "primary"} title="Connect email (SMTP)" description="We sign in to check the details before saving. The password is stored encrypted." action={connectEmailAction.bind(null, subAccountId)} submitLabel="Check and save">
                <Field label="From address" name="address" type="email" required placeholder="hello@yourclinic.in" />
                <Field label="From name" name="displayName" hint="optional" placeholder="Smile Dental" />
                <div className="grid grid-cols-[1fr_100px] gap-3">
                  <Field label="SMTP server" name="host" required placeholder="smtp.gmail.com" />
                  <Field label="Port" name="port" type="number" defaultValue={465} required />
                </div>
                <Field label="Username" name="user" required autoComplete="off" />
                <Field label="Password / app password" name="password" type="password" required autoComplete="off" />
              </FormDialog>
              {email ? (
                <ActionForm action={disconnectChannelAction.bind(null, subAccountId, "email")}>
                  <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Two-way email (IMAP)"
            description={imap ? `Reading ${imap.address}` : "Connect the mailbox your contacts reply to. Their emails, and the replies you send from Gmail or Outlook itself, appear in their conversation. Works with built-in email (set it as your reply-to address) or your own SMTP."}
            actions={imap ? <Badge tone={imap.lastError ? "warning" : "success"}>{imap.lastError ? "Needs attention" : "Connected"}</Badge> : null}
          />
          <CardBody className="space-y-3 text-sm">
            {imap?.lastError ? <p className="text-danger">Last problem: {imap.lastError}</p> : null}
            {imap ? (
              <p className="text-muted">
                Checked every few minutes{imapSync.lastSyncAt ? ` (last ${zoneTime(imapSync.lastSyncAt, ctx.subAccount.timezone)})` : ""}. {imapSync.createContacts ? "New senders become contacts." : "Only emails from existing contacts are added."}{" "}
                {imapSync.sentPath ? `Replies you send from the mailbox (${imapSync.sentPath}) show as “Sent from mailbox”.` : "Replies you send from the mailbox show once its Sent folder is found."} Nothing in your mailbox is changed; emails stay unread.
              </p>
            ) : (
              <p className="text-muted">Only new emails from the moment you connect. Newsletters and auto-replies are skipped. Gmail and Zoho need an “app password”.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <FormDialog trigger={imap ? "Replace" : "Connect mailbox"} triggerVariant={imap ? "secondary" : "primary"} title="Connect a mailbox (IMAP)" description="We sign in to check the details before saving. The password is stored encrypted." action={connectImapAction.bind(null, subAccountId)} submitLabel="Check and save">
                <Field label="Email address" name="address" type="email" required placeholder="hello@yourclinic.in" />
                <div className="grid grid-cols-[1fr_100px] gap-3">
                  <Field label="IMAP server" name="host" required placeholder="imap.gmail.com" />
                  <Field label="Port" name="port" type="number" defaultValue={993} required />
                </div>
                <Field label="Username" name="user" required autoComplete="off" />
                <Field label="Password / app password" name="password" type="password" required autoComplete="off" />
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="createContacts" className="mt-0.5" />
                  <span>Also add emails from people who aren't contacts yet (creates contacts)</span>
                </label>
              </FormDialog>
              {imap ? (
                <ActionForm action={disconnectChannelAction.bind(null, subAccountId, "imap")}>
                  <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </CardBody>
        </Card>

        </ChannelSection>
          ),
          chat: (
        <ChannelSection id="chat" icon={Bot} title="Website chat and AI" description="A chat button for your website, and an AI assistant that answers chat and WhatsApp for you.">
        <Card data-chat-card="">
          <CardHeader
            title="Website chat"
            description="A chat button on your website. Visitors leave their name and email (or phone) and chat with you; it all lands here in Conversations."
            actions={chat ? <Badge tone={chatSettings.enabled ? "success" : "neutral"}>{chatSettings.enabled ? "On" : "Off"}</Badge> : null}
          />
          <CardBody className="space-y-3 text-sm">
            {chat ? (
              <div className="space-y-1">
                <p className="text-muted">Paste this before &lt;/body&gt; on every page of your website (or in a page&apos;s body code):</p>
                <CopyLink url={chatEmbedCode(origin, chat.id)} />
                <p className="text-muted">
                  Reply from the conversation with <span className="font-medium text-ink">Website chat</span> picked; the visitor sees it while the chat is open. If they&apos;ve left, reply by email or WhatsApp.
                </p>
              </div>
            ) : null}
            <FormDialog trigger={chat ? "Edit" : "Set up chat"} triggerVariant={chat ? "secondary" : "primary"} title="Website chat" action={saveChatWidgetAction.bind(null, subAccountId)} submitLabel="Save">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="enabled" defaultChecked={chat ? chatSettings.enabled : true} /> Show the chat on the website
              </label>
              <Field label="Title" name="title" maxLength={60} placeholder="Chat with us" defaultValue={chatSettings.title} />
              <div>
                <Label htmlFor="chat-greeting">Greeting</Label>
                <Textarea id="chat-greeting" name="greeting" rows={2} maxLength={300} placeholder="Hi! Ask us anything — we usually reply within a few minutes." defaultValue={chatSettings.greeting} />
              </div>
              <div className="flex items-center gap-3">
                <Label htmlFor="chat-color">Colour</Label>
                <input id="chat-color" type="color" name="color" defaultValue={chatSettings.color} className="h-9 w-14 cursor-pointer rounded border border-line bg-surface" />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="askPhone" defaultChecked={chatSettings.askPhone} /> Also ask for a phone number (email or phone is then enough)
              </label>
              <fieldset className="flex items-center gap-4 text-sm">
                <legend className="mb-1 font-medium text-ink">Button on the</legend>
                {(["right", "left"] as const).map((side) => (
                  <label key={side} className="flex items-center gap-2">
                    <input type="radio" name="position" value={side} defaultChecked={chatSettings.position === side} /> {side === "right" ? "Right" : "Left"}
                  </label>
                ))}
              </fieldset>
              <fieldset className="space-y-2 rounded-lg border border-line p-3 text-sm" data-chat-hours="">
                <legend className="px-1 font-medium text-ink">Office hours</legend>
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="hoursOn" defaultChecked={chatSettings.hours.on} /> Show when you&apos;re away (in this account&apos;s time zone)
                </label>
                <div className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-label="Open on">
                  {WEEKDAYS.map((d) => (
                    <label key={d} className="flex items-center gap-1 capitalize">
                      <input type="checkbox" name="hoursDays" value={d} defaultChecked={chatSettings.hours.days.includes(d)} /> {d}
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="From" name="hoursFrom" type="time" defaultValue={chatSettings.hours.from} className="w-32" />
                  <Field label="Until" name="hoursTo" type="time" defaultValue={chatSettings.hours.to} className="w-32" />
                </div>
                <div>
                  <Label htmlFor="chat-away">Away message</Label>
                  <Textarea id="chat-away" name="awayMessage" rows={2} maxLength={300} placeholder="We're away right now. Leave a message and we'll reply when we're back, tomorrow at 10:00 am." defaultValue={chatSettings.awayMessage} />
                  <p className="mt-1 text-xs text-muted">Shown in the chat outside office hours. Visitors can still write; the AI still answers if AI replies are on.</p>
                </div>
              </fieldset>
            </FormDialog>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="AI replies"
            description="The AI answers website chat and WhatsApp messages with your business details, and hands the conversation to your team when it can't help. It uses this account's AI connection (Settings → AI)."
            actions={<Badge tone={ai.enabled ? "success" : "neutral"}>{ai.enabled ? "On" : "Off"}</Badge>}
          />
          <CardBody className="space-y-3 text-sm">
            {aiKey ? (
              <p className="text-muted">
                Using your AI connection: {aiKey.source === "agency" ? "your agency's AI" : `${aiKey.label} (${aiKey.model}, your own key)`}.{" "}
                <Link href={`/s/${subAccountId}/settings/ai`} className="font-medium text-accent hover:underline">
                  Settings → AI
                </Link>{" "}
                {ai.enabled ? `Answers ${ai.channels.map((c) => AI_REPLY_CHANNELS[c]).join(", ")}; hands off after ${ai.maxReplies} replies.` : null}
              </p>
            ) : (
              <p className="text-muted">
                Connect AI first under{" "}
                <Link href={`/s/${subAccountId}/settings/ai`} className="font-medium text-accent hover:underline">
                  Settings → AI
                </Link>{" "}
                (Claude, ChatGPT, Grok or OpenRouter), or ask your agency to add a key. Without one, conversations go straight to your team.
              </p>
            )}
            <p className="text-muted">A team member&apos;s reply stops the AI in that conversation. Email is never answered by the AI.</p>
            <FormDialog trigger={ai.enabled ? "Edit" : "Set up AI replies"} triggerVariant={ai.enabled ? "secondary" : "primary"} title="AI replies" action={saveConversationAiAction.bind(null, subAccountId)} submitLabel="Save">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="enabled" defaultChecked={ai.enabled} /> Let the AI reply
              </label>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium text-ink">Channels</legend>
                {(Object.keys(AI_REPLY_CHANNELS) as (keyof typeof AI_REPLY_CHANNELS)[]).map((c) => (
                  <label key={c} className="mr-4 inline-flex items-center gap-2 text-sm">
                    <input type="checkbox" name="channels" value={c} defaultChecked={ai.channels.includes(c)} /> {AI_REPLY_CHANNELS[c]}
                  </label>
                ))}
              </fieldset>
              <Field label="Assistant name" name="name" maxLength={60} placeholder="Asha from Smile Dental" defaultValue={ai.name} />
              <div>
                <Label htmlFor="ai-instructions">Instructions</Label>
                <Textarea id="ai-instructions" name="instructions" rows={4} maxLength={4000} placeholder="Help people choose a treatment and get them to book a free consultation: https://…" defaultValue={ai.instructions} />
              </div>
              <KnowledgeField subAccountId={subAccountId} defaultValue={ai.knowledge} pages={knowledgePages.map((p) => ({ id: p.id, title: p.title, published: !!p.publishedAt }))} />
              <div>
                <Label htmlFor="ai-handoff">Hand-off message</Label>
                <Textarea id="ai-handoff" name="handoffMessage" rows={2} maxLength={500} placeholder={DEFAULT_HANDOFF} defaultValue={ai.handoffMessage} />
              </div>
              <Field label="Hand off after this many AI replies in a conversation" name="maxReplies" type="number" min={1} max={50} defaultValue={String(ai.maxReplies)} />
            </FormDialog>
          </CardBody>
        </Card>

        </ChannelSection>
          ),
        }}
      />
    </>
  );
}

/** One group of channels (a tab's panel): a heading with an icon and a line on what it's for, then its cards. */
function ChannelSection({ id, icon: Icon, title, description, actions, children }: { id: string; icon: LucideIcon; title: string; description: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand" aria-hidden>
            <Icon className="size-4" />
          </span>
          <div className="min-w-0">
            <h2 id={`${id}-title`} className="text-base font-semibold text-ink">{title}</h2>
            <p className="mt-0.5 max-w-2xl text-sm text-muted">{description}</p>
          </div>
        </div>
        {actions}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">{children}</div>
    </section>
  );
}
