import { listSnippets } from "@asr/core";
import { ArrowLeft, TextQuote } from "lucide-react";
import { ButtonLink, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { NewSnippetButton, SnippetRowActions } from "./snippet-dialogs";

export const metadata = { title: "Snippets" };

/** Saved replies the team drops into a conversation, with merge fields filled for the contact. */
export default async function SnippetsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "conversations");
  const canWrite = ctx.level === "platform_admin" || ctx.permissions.includes("conversations.send");
  const list = await asUser((tx) => listSnippets(tx, subAccountId));
  return (
    <>
      <PageHeader
        title="Snippets"
        description="Saved replies for questions you answer often. In a conversation, click Snippets to drop one in: merge fields like {{contact.first_name}} are filled for that person, and you can edit it before sending."
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`/s/${subAccountId}/conversations`} variant="ghost">
              <ArrowLeft /> Conversations
            </ButtonLink>
            {canWrite ? <NewSnippetButton subAccountId={subAccountId} /> : null}
          </div>
        }
      />
      {list.length === 0 ? (
        <EmptyState icon={TextQuote} title="No snippets yet" action={canWrite ? <NewSnippetButton subAccountId={subAccountId} /> : undefined}>
          For example your price list, directions to the clinic, or how to pay.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Name</th>
                <th className={table.th}>Reply</th>
                {canWrite ? <th className={table.th}><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} className={table.row}>
                  <td className={`${table.td} font-medium text-ink`}>{s.name}</td>
                  <td className={`${table.td} max-w-xl`}>
                    <p className="line-clamp-2 whitespace-pre-wrap text-muted">{s.body}</p>
                  </td>
                  {canWrite ? (
                    <td className={table.td}>
                      <SnippetRowActions subAccountId={subAccountId} snippet={s} />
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
