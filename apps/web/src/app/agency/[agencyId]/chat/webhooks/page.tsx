import { canManageAgencyWebhooks, getCommHubRail, listCommWebhooks } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { WebhooksPanel } from "./webhooks-panel";

export const metadata = { title: "Team Chat Webhooks" };

/**
 * Team Chat Webhooks (docs/COMM-HUB.md "Webhooks"): everyone on the agency's team has their own; agency owners also
 * manage the agency's. Read as the person (RLS), so nobody else's webhook shows; the clients to pick from are the ones
 * in their Client Hub.
 */
export default async function TeamChatWebhooksPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  await requireAgencySection(agencyId, "chat");
  const { webhooks, owner, clients } = await asUser(async (tx) => ({
    webhooks: await listCommWebhooks(tx, agencyId),
    owner: await canManageAgencyWebhooks(tx, agencyId),
    clients: (await getCommHubRail(tx, agencyId)).clients.map((c) => ({ id: c.sub_account_id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
  }));
  return (
    <div className="max-w-4xl">
      <PageHeader
        back={{ href: `/agency/${agencyId}/chat`, label: "Back to Client Hub" }}
        title="Team Chat Webhooks"
        description="Send new chat messages to a bot or another app the moment they arrive. Clients you leave out send nothing at all."
      />
      <WebhooksPanel agencyId={agencyId} webhooks={webhooks} canManageAgency={owner} clients={clients} />
    </div>
  );
}
