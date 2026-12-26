import { getSupportThread, isAgencyDesk, listAgencySupportTeam, markSupportRead } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { agencyReplyAction, agencyUpdateAction, askAsrAboutAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { formatWhen, StaffReplyForm, StatusBadge, TicketMessages, threadPlace } from "@/components/support/tickets";
import { Badge, Card, Label, PageHeader, SelectField, Textarea } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { accountHome } from "@/lib/account-home";

export const metadata = { title: "Client ticket" };

/**
 * One client ticket or chat on the agency's desk (docs/SUPPORT.md "Who answers what"): the conversation, the reply box
 * (emailed to the client, or a note for the team), status, priority and assignment, and "Ask ASR support about this".
 */
export default async function ClientTicketPage({ params }: { params: Promise<{ agencyId: string; id: string }> }) {
  const { agencyId, id } = await params;
  await requireAgencySection(agencyId, "client_tickets");
  const data = await asUser(async (tx) => {
    const found = await getSupportThread(tx, id);
    if (!found || found.thread.agencyId !== agencyId || found.thread.desk !== "agency" || !(await isAgencyDesk(tx, agencyId))) return null;
    await markSupportRead(tx, id);
    return { ...found, team: await listAgencySupportTeam(tx, agencyId) };
  });
  if (!data) notFound();
  const { thread, messages, team } = data;
  const names = new Map(team.map((s) => [s.userId, s.name]));
  const base = `/agency/${agencyId}/help/clients`;
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={base} className="text-muted hover:underline">
          ← Tickets
        </Link>
      </nav>
      <PageHeader
        title={thread.subject}
        description={`#${thread.number} · ${thread.kind === "chat" ? "Chat" : "Ticket"} · opened ${formatWhen(thread.createdAt)}`}
        actions={<StatusBadge status={thread.status} viewer="staff" />}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          <TicketMessages thread={thread} messages={messages} viewer="staff" staffNames={names} helpBase={`/agency/${agencyId}/help`} />
          <Card className="p-4">
            <StaffReplyForm action={agencyReplyAction.bind(null, agencyId, thread.id)} />
          </Card>
        </div>
        <aside className="space-y-4">
          <Card className="space-y-1 p-4 text-sm">
            <h2 className="mb-1 font-medium text-ink">Client</h2>
            <p className="text-ink">{thread.requesterName ?? "Someone who has left"}</p>
            {thread.requesterEmail ? (
              <p>
                <a href={`mailto:${thread.requesterEmail}`} className="text-muted hover:underline">
                  {thread.requesterEmail}
                </a>
              </p>
            ) : null}
            <p className="text-muted">{threadPlace(thread)}</p>
            {thread.selfManaged ? <Badge>Self-managed</Badge> : null}
            {thread.subAccountId ? (
              <p className="pt-2">
                <Link href={accountHome(thread.subAccountId)} className="text-brand hover:underline">
                  Open the client account
                </Link>
              </p>
            ) : null}
          </Card>
          <Card className="p-4">
            <ActionForm action={agencyUpdateAction.bind(null, agencyId, thread.id)} className="space-y-3">
              <SelectField label="Status" name="status" defaultValue={thread.status === "bot" ? "open" : thread.status}>
                <option value="open">Open</option>
                <option value="pending">Waiting on client</option>
                <option value="solved">Solved</option>
              </SelectField>
              <SelectField label="Priority" name="priority" defaultValue={thread.priority}>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </SelectField>
              <SelectField label="Assigned to" name="assigned" defaultValue={thread.assignedTo ?? ""}>
                <option value="">Nobody</option>
                {team.map((s) => (
                  <option key={s.userId} value={s.userId}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
              <SubmitButton variant="secondary" className="w-full">
                Save
              </SubmitButton>
            </ActionForm>
          </Card>
          <Card className="p-4" data-ask-asr>
            <ActionForm action={askAsrAboutAction.bind(null, agencyId, thread.id)} className="space-y-3">
              <Label htmlFor="ask-asr" hint="Opens a ticket with ASR support about this client account. Your client doesn't see it.">
                Ask ASR support about this
              </Label>
              <Textarea id="ask-asr" name="body" rows={4} required maxLength={10000} />
              <SubmitButton variant="secondary" className="w-full">
                Send to ASR support
              </SubmitButton>
            </ActionForm>
          </Card>
        </aside>
      </div>
    </>
  );
}
