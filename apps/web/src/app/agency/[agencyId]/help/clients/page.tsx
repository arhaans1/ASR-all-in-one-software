import { getAgencySupportSettings, listAgencyAiKeys, listClientChatAccounts, listSupportThreads, supportInboxCounts, type SupportStatus } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { saveAgencySupportAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TicketList } from "@/components/support/tickets";
import { Card, Checkbox, EmptyState, Field, PageHeader, SelectField, cn } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Tickets" };

const TABS: { key: string; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "pending", label: "Waiting on client" },
  { key: "solved", label: "Solved" },
  { key: "bot", label: "With the assistant" },
  { key: "all", label: "All" },
];

const CLIENTS: { key?: "self" | "managed"; label: string }[] = [{ label: "All clients" }, { key: "self", label: "Self-managed" }, { key: "managed", label: "Managed by you" }];

/**
 * The agency's own support desk (docs/SUPPORT.md "Who answers what"): tickets and chats from its client accounts'
 * people. ASR never sees them. `?clients=self` shows only those of self-managed clients, who have no chat with the agency
 * and aren't in the Client Hub (docs/COMM-HUB.md "Self-managed accounts"); `managed` the others. Everyone on
 * the agency team answers here; white-label managers choose whether clients can raise tickets, where they're emailed and
 * whether clients get a help chat on the agency's own AI key.
 */
export default async function ClientTicketsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ status?: string; clients?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const tab = TABS.some((t) => t.key === sp.status) ? sp.status! : "open";
  const clients = sp.clients === "self" || sp.clients === "managed" ? sp.clients : undefined;
  const access = await requireAgencySection(agencyId, "client_tickets");
  const canWhiteLabel = access.permissions.includes("white_label.manage");
  const data = await asUser(async (tx, user) => ({
    threads: await listSupportThreads(tx, user.sub, { agencyId, desk: "agency", management: clients, status: tab === "all" ? undefined : (tab as SupportStatus), limit: 200 }),
    all: await supportInboxCounts(tx, user.sub, agencyId),
    self: await supportInboxCounts(tx, user.sub, agencyId, "self"),
    managed: await supportInboxCounts(tx, user.sub, agencyId, "managed"),
    settings: await getAgencySupportSettings(tx, agencyId),
    hasKey: canWhiteLabel ? (await listAgencyAiKeys(tx, agencyId)).length > 0 : false,
    clients: canWhiteLabel ? await listClientChatAccounts(tx, agencyId) : [],
  }));
  const base = `/agency/${agencyId}/help/clients`;
  const counts = data[clients ?? "all"];
  const count = (k: string) => (k === "open" ? counts.open : k === "pending" ? counts.pending : null);
  const href = (status: string, by?: string) => {
    const q = new URLSearchParams({ ...(status === "open" ? {} : { status }), ...(by ? { clients: by } : {}) }).toString();
    return q ? `${base}?${q}` : base;
  };
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={`/agency/${agencyId}/help`} className="text-muted hover:underline">
          ← Help
        </Link>
      </nav>
      <PageHeader
        title="Tickets"
        description={`Support tickets from your client accounts come to you, not to ASR. Self-managed clients have no chat with you, so this is how they reach you. ${counts.mine} assigned to you · ${counts.unassigned} open and unassigned.`}
      />
      <div className="space-y-6">
        <div>
          <nav className="mb-3 flex flex-wrap gap-1.5" aria-label="Clients">
            {CLIENTS.map((c) => (
              <Link
                key={c.label}
                href={href(tab, c.key)}
                aria-current={clients === c.key ? "page" : undefined}
                className={cn("rounded-full px-3 py-1 text-sm font-medium", clients === c.key ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}
              >
                {c.label} <span className="text-xs tabular-nums opacity-80" title="Open">{data[c.key ?? "all"].open}</span>
              </Link>
            ))}
          </nav>
          <nav className="mb-4 flex flex-wrap gap-1" aria-label="Status">
            {TABS.map((t) => (
              <Link
                key={t.key}
                href={href(t.key, clients)}
                aria-current={tab === t.key ? "page" : undefined}
                className={cn("rounded-lg px-3 py-1.5 text-sm", tab === t.key ? "bg-surface-muted font-medium text-ink" : "text-muted hover:text-ink")}
              >
                {t.label}
                {count(t.key) !== null ? <span className="ml-1 text-xs text-muted">{count(t.key)}</span> : null}
              </Link>
            ))}
          </nav>
          <TicketList
            threads={data.threads}
            base={base}
            viewer="staff"
            showPlace
            empty={<EmptyState title="Nothing here">When people in your {clients === "self" ? "self-managed " : clients === "managed" ? "managed " : ""}client accounts raise a ticket or ask for a person in the help chat, it shows up here.</EmptyState>}
          />
        </div>
        {canWhiteLabel ? (
          <Card className="p-5" data-client-support>
            <h2 className="mb-1 font-medium text-ink">Support for your client accounts</h2>
            <p className="mb-4 text-sm text-muted">
              Your clients always have the help articles. Their tickets come to this page and to your support email (your agency owners if you leave it
              empty), and your replies reach them by email and in their ticket.
            </p>
            <ActionForm action={saveAgencySupportAction.bind(null, agencyId)} className="space-y-4">
              <SelectField label="Client accounts can" name="client_support" defaultValue={data.settings.clientSupport}>
                <option value="agency">Raise tickets with us</option>
                <option value="off">Only read the help articles</option>
              </SelectField>
              <Field
                label="Support email"
                name="support_email"
                type="email"
                defaultValue={data.settings.supportEmail ?? ""}
                maxLength={254}
                placeholder="support@youragency.com"
                hint="Where new client tickets and replies are emailed. Replying from it answers the client."
              />
              {/* While the help chat is off, the per-account list is greyed out: it only applies once the chat is on. */}
              <div className="[&:has([name=client\_chat]:not(:checked))_[data-chat-clients]]:pointer-events-none [&:has([name=client\_chat]:not(:checked))_[data-chat-clients]]:opacity-50 [&:has([name=client\_chat]:checked)_[data-chat-off]]:hidden">
                <Checkbox
                  name="client_chat"
                  defaultChecked={data.settings.clientChat}
                  label="Give client accounts the help chat (the assistant answers from the help articles, then passes the chat to you)"
                />
                <p className="mt-1 text-xs text-muted">
                  The chat runs on your own AI key, so your account is billed for it, never ASR&apos;s.{" "}
                  {data.hasKey ? (
                    "It uses your writing model's provider when you have its key."
                  ) : (
                    <>
                      Add a key first in{" "}
                      <Link href={`/agency/${agencyId}/ai`} className="text-brand underline">
                        AI settings
                      </Link>
                      .
                    </>
                  )}
                </p>
                {data.clients.length ? (
                  <fieldset className="mt-3" data-chat-clients>
                    <legend className="mb-1 text-sm font-medium text-ink">Client accounts with the chat</legend>
                    <p className="mb-2 text-xs text-muted">
                      Untick a client account to leave it out. It keeps the help articles and tickets. New client accounts get the chat.
                      <span data-chat-off> Turn on the help chat above to use this list.</span>
                    </p>
                    <input type="hidden" name="chat_clients" value="1" />
                    <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-line p-3">
                      {data.clients.map((c) => (
                        <div key={c.id}>
                          <Checkbox name="chat_client" value={c.id} defaultChecked={c.chat} label={c.name} />
                        </div>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
              </div>
              <div className="flex justify-end">
                <SubmitButton variant="secondary">Save</SubmitButton>
              </div>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
