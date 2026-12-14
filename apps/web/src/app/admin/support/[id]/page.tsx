import { getSupportThread, listSupportStaff, markSupportRead } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { staffReplyAction, staffUpdateAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { formatWhen, StaffReplyForm, StatusBadge, TicketMessages, threadPlace } from "@/components/support/tickets";
import { Card, PageHeader, SelectField } from "@/components/ui";
import { asSupportStaff } from "@/lib/session";

export const metadata = { title: "Support ticket" };

/** Super admin: one ticket or chat, the reply box (reply or staff note) and status, priority and assignment. */
export default async function SupportThreadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await asSupportStaff(async (tx) => {
    const found = await getSupportThread(tx, id);
    if (!found) return null;
    await markSupportRead(tx, id);
    return { ...found, staff: await listSupportStaff(tx) };
  });
  if (!data) notFound();
  const { thread, messages, staff } = data;
  const names = new Map(staff.map((s) => [s.userId, s.name]));
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Support" }} currentHref="/admin/support">
      <nav className="mb-3 text-sm">
        <Link href="/admin/support" className="text-muted hover:underline">
          ← Support inbox
        </Link>
      </nav>
      <PageHeader title={thread.subject} description={`#${thread.number} · ${thread.kind === "chat" ? "Chat" : "Ticket"} · opened ${formatWhen(thread.createdAt)}`} actions={<StatusBadge status={thread.status} viewer="staff" />} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          <TicketMessages thread={thread} messages={messages} viewer="staff" staffNames={names} helpBase="/admin/help/a" />
          <Card className="p-4">
            <StaffReplyForm action={staffReplyAction.bind(null, thread.id)} />
          </Card>
        </div>
        <aside className="space-y-4">
          <Card className="space-y-1 p-4 text-sm">
            <h2 className="mb-1 font-medium text-ink">Customer</h2>
            <p className="text-ink">{thread.requesterName ?? "Someone who has left"}</p>
            {thread.requesterEmail ? (
              <p>
                <a href={`mailto:${thread.requesterEmail}`} className="text-muted hover:underline">
                  {thread.requesterEmail}
                </a>
              </p>
            ) : null}
            <p className="text-muted">{threadPlace(thread)}</p>
            <p className="pt-2">
              <Link href={`/admin/agencies/${thread.agencyId}`} className="text-brand hover:underline">
                Open the agency
              </Link>
            </p>
          </Card>
          <Card className="p-4">
            <ActionForm action={staffUpdateAction.bind(null, thread.id)} className="space-y-3">
              <SelectField label="Status" name="status" defaultValue={thread.status === "bot" ? "open" : thread.status}>
                <option value="open">Open</option>
                <option value="pending">Waiting on customer</option>
                <option value="solved">Solved</option>
              </SelectField>
              <SelectField label="Priority" name="priority" defaultValue={thread.priority}>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </SelectField>
              <SelectField label="Assigned to" name="assigned" defaultValue={thread.assignedTo ?? ""}>
                <option value="">Nobody</option>
                {staff.map((s) => (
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
        </aside>
      </div>
    </AppShell>
  );
}
