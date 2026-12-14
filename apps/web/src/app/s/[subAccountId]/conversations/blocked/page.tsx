import { listMessageBlockedContacts } from "@asr/core";
import { ArrowLeft, Ban } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ButtonLink, EmptyState, PageHeader, formatDate, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { ContactBlockButton } from "../thread-menu";

export const metadata = { title: "Blocked contacts" };

/** Contacts whose messages are blocked (docs/CONVERSATIONS.md "Blocking a contact"), with Unblock. */
export default async function BlockedContactsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "conversations");
  const canWrite = ctx.level === "platform_admin" || ctx.permissions.includes("conversations.send");
  const list = await asUser((tx) => listMessageBlockedContacts(tx, subAccountId));
  return (
    <>
      <PageHeader
        title="Blocked contacts"
        description="New messages from these contacts are dropped: they don't show in Conversations and start no notifications, automations or AI replies. Nothing was sent to them and nothing changed on Facebook, Instagram or WhatsApp. Messages they sent while blocked aren't kept."
        actions={
          <ButtonLink href={`/s/${subAccountId}/conversations`} variant="ghost">
            <ArrowLeft /> Conversations
          </ButtonLink>
        }
      />
      {list.length === 0 ? (
        <EmptyState icon={Ban} title="No blocked contacts">
          Block someone from the ⋯ menu in their conversation, or with Block contact on their contact page.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Contact</th>
                <th className={table.th}>Blocked</th>
                {canWrite ? <th className={table.th}><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.contactId} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/s/${subAccountId}/contacts/${b.contactId}`} className="font-medium text-ink hover:underline">
                      {b.name}
                    </Link>
                    <p className="text-xs text-muted">{[b.phone, b.email].filter(Boolean).join(" · ")}</p>
                  </td>
                  <td className={table.td}>
                    {formatDate(b.blockedAt)}
                    {b.blockedBy ? <span className="text-muted"> · by {b.blockedBy}</span> : null}
                  </td>
                  {canWrite ? (
                    <td className={`${table.td} text-right`}>
                      <ContactBlockButton subAccountId={subAccountId} contactId={b.contactId} name={b.name} blocked />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
